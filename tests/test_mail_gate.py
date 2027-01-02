"""What of an email may leave the Pi, and what happens with one no model reads. On test_school_dates.py's rig, over a
fake Gmail. All mail is made up. Today is Wed Oct 21, 2026, 9 AM."""
import re
import time
from datetime import date, datetime

import pytest

import test_school_dates as t
from harness import mail_dates, mail_gate, school_dates
from harness.engines import EngineError
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_school_dates import CONCERT, CONCERT_TEXT, OFFICE, PUT, TEACHER, family, item, no_network, s, tick, told, told_or_kept, kept  # noqa: F401

TODAY = date(2026, 10, 21)
SENT = datetime(2026, 10, 21, 8, 0)                                # a Wednesday, 8 AM


def arrives(s, subject, text, *items, frm=OFFICE, sent="Wed, 21 Oct 2026 08:00:00 -0400", **kw):
    """One email comes in and is read."""
    n = len(s.inbox.mail) + 1
    s.inbox.mail[n] = t.raw(n, subject, text, frm, **kw).replace(b"Tue, 20 Oct 2026 08:00:00 -0400", sent.encode())
    s.engine.answers[subject] = list(items)
    reads(s, 1)
    for _ in range(3):
        tick(s, minutes=2)


def reads(s, n=6):
    for _ in range(n):
        s.clock.advance(minutes=6)
        tick(s, minutes=2)


# -- what may leave the Pi ------------------------------------------------------------------------------------------

@pytest.mark.parametrize("text, days", [
    ("The play is Nov 9.", ["2026-11-09"]), ("The play is on 11/9 at 6 PM.", ["2026-11-09"]), ("Mon., Nov. 9th", ["2026-11-09"]),
    ("The 9th of November", ["2026-11-09"]), ("Hat day is Jan 5.", ["2027-01-05"]), ("June 10, 2027", ["2027-06-10"]),
    ("Your policy renews June 10.", ["2027-06-10"]), ("Renews Aug 1", ["2027-08-01"]),               # with no year, up to ten months off
    # none
    ("It was Sept 9.", []), ("Rae was out on Oct 19.", []), ("It was today, Oct 21.", []), ("Read pages 10 to 12.", []), ("Nov 9, 2025", []), ("Call 555-010-0199 by 4:15.", []), ("You may 9 times.", [])])
def test_a_day_still_to_come_written_as_a_date_counts(text, days):
    assert [d.isoformat() for d in mail_gate.coming(text, TODAY)] == days


@pytest.mark.parametrize("text, days", [
    ("Due 2026-11-09", ["2026-11-09"]), ("See you Monday the 9th.", ["2026-11-09"]), ("On Friday, the 4th", ["2026-12-04"]),
    ("Ref 2026-13-40", []), ("From 2026-10-01", []), ("It was Monday the 19th.", [])])
def test_a_day_written_as_numbers_or_a_weekday_with_a_number_counts_too(text, days):
    assert [d.isoformat() for d in mail_gate.coming(text, TODAY)] == days


@pytest.mark.parametrize("text, days", [
    ("Wear red tomorrow.", ["2026-10-22"]), ("Hats the day after tomorrow", ["2026-10-23"]), ("The play is tonight.", ["2026-10-21"]),
    ("Pick up at noon this afternoon", ["2026-10-21"]), ("The game is today at 6 PM.", ["2026-10-21"]),
    ("The game is today, Oct 21, at 6 PM.", ["2026-10-21"]), ("Hat day is this Friday.", ["2026-10-23"]),
    ("Hat day is this coming Friday.", ["2026-10-23"]), ("Hat day is this Friday, maybe at noon.", ["2026-10-23"]), ("The play is Nov 9, and bring a hat tomorrow.", ["2026-10-22", "2026-11-09"]),
    # which day, code can't tell: it counts as one to come, with no day named for it
    ("We start Monday!", []), ("Bring it Fri or Sat", []), ("Due by next Thursday.", []), ("Book club is on Wednesdays.", []),
    ("Due 9.11.2026", []), ("Return it within 30 days.", []),
    ("It expires in 2 weeks.", []), ("Offer ends in the next 10 days", []), ("Forms are due in two days.", []), ("See you on the 9th.", []), ("Today the game is at 5:15.", ["2026-10-21"])])
def test_a_day_said_in_words_counts_from_the_day_it_was_sent(text, days):
    assert mail_gate.ahead(text, SENT, TODAY) == ([date.fromisoformat(d) for d in days], True)


@pytest.mark.parametrize("text", [
    "Rae was quiet today.", "Rae was out today, Oct 21.", "We met today at 7 AM.", "This morning was fun.", "It rained last Thursday.",
    "It rained this past Monday.", "Rae was out Monday, Oct 19.", "Rae was out on Monday the 19th.", "From 2026-10-01.", "The kids sat in the sun and wed a tune.",
    "Read by the 3rd grade.", "Yesterday was fun.", "See you next week.", "Have a great weekend!"])
def test_words_for_no_day_to_come_do_not_count(text):
    said = text == "Rae was out on Monday the 19th."                     # code can't place it: open, as before round 3
    assert mail_gate.ahead(text, SENT, TODAY) == ([], said)


@pytest.mark.parametrize("text, today, given", [
    ("Wear red tomorrow.", date(2026, 10, 22), True), ("Wear red tomorrow.", date(2026, 10, 23), False),
    ("The play is tonight.", date(2026, 10, 22), False), ("Hat day is this Friday.", date(2026, 10, 24), False),
    ("We start Monday!", date(2026, 10, 27), True), ("We start Monday!", date(2026, 12, 1), False)])
def test_a_mail_read_late_counts_only_days_not_gone_by(text, today, given):
    assert mail_gate.ahead(text, SENT, today)[1] is given


@pytest.mark.parametrize("subject", ["A note from school", "Hats"])            # the second has none of the words mail is picked by
@pytest.mark.parametrize("text", ["Wear red tomorrow.", "Hat day is Thursday.", "The game is today at 6 PM."])
def test_a_teachers_mail_with_only_a_day_in_words_is_read_and_he_gets_its_card(s, subject, text):
    day = "2026-10-21" if "today" in text else "2026-10-22"
    arrives(s, subject, text, item("Hat day", day), frm=TEACHER)
    [(said, buttons)] = told(s)
    assert s.engine.asked == [subject] and "Hat day" in said and buttons == ["Apply", "Leave it"]


def test_a_day_in_words_counts_by_his_clock_and_the_model_is_told_the_day_it_was_sent(s, monkeypatch):
    sent = spy(s, monkeypatch)
    arrives(s, "School hats", "Wear red tomorrow.", sent="Wed, 21 Oct 2026 02:30:00 +0000")          # Tuesday, 10:30 PM
    [user] = sent
    assert "\nSent: Tuesday, 2026-10-20\n" in user and "counts from the day it was sent" in user
    arrives(s, "School play", "The play is tomorrow.", sent="Tue, 20 Oct 2026 02:30:00 +0000")       # Monday: gone by
    assert len(sent) == 1


def test_all_mail_from_a_sender_he_lists_is_read_whatever_its_subject_and_from_no_other(s):
    arrives(s, "Hats", CONCERT_TEXT, CONCERT, frm=TEACHER, name="R Lane")
    arrives(s, "Hats again", CONCERT_TEXT, CONCERT, frm="someone@else.example", name="Ana")
    assert s.engine.asked == ["Hats"]


@pytest.mark.parametrize("proven, button, there", [(True, "Undo", PUT), (False, "Apply", [])])
def test_a_date_from_a_sender_he_lists_takes_the_road_of_any_school_date_when_no_word_says_school(s, proven, button, there):
    arrives(s, "Hello", CONCERT_TEXT, CONCERT, frm=TEACHER, name="R Lane", proven=proven)
    [(_, buttons)] = told(s)
    assert buttons[0] == button and family(s) == there


@pytest.mark.parametrize("school", [True, False])
@pytest.mark.parametrize("proven", [True, False])
def test_a_date_from_a_sender_he_lists_asks_first_when_no_word_in_the_mail_says_school(s, school, proven):
    arrives(s, "Hello", "Hat day is tomorrow.", item("Hat day", "2026-10-22", school=school), frm=TEACHER, name="R Lane", proven=proven, hello="Hello everyone in the team,")
    [(said, buttons)] = told(s)
    assert "Hat day" in said and buttons == ["Apply", "Leave it"] and family(s) == []


def test_a_private_word_counts_in_mail_from_a_sender_he_lists_that_never_says_school(s):
    arrives(s, "A note", "Rae was upset. Can we talk tomorrow?", frm=TEACHER, name="R Lane", hello="Hello everyone in the team,")
    [(said, buttons)] = told_or_kept(s)
    assert s.engine.asked == [] and not buttons and said.startswith("<b>Not read, as it has something private in it:</b> A note\n")
    assert said.endswith("\nIt writes Thu Oct 22.\n\nNone of this went on a calendar.")


UNDATED = ("<b>This email from school or about a child says something on today or a week, or that something is off or moved, but "
           "its own words give no day to come:</b> ")


@pytest.mark.parametrize("text, said", [
    ("No class today.", False), ("School closes early on Oct 21, as it snows.", False), ("Hats start next week.", False),
    ("We begin again this week.", False), ("The party is on Halloween.", False), ("The winter concert is cancelled.", True),
    ("Sadly we had to call the concert off.", True), ("The concert won\u2019t be held.", True), ("The play has moved to next week.", True),
    ("The play is cancelled.", True)])
def test_a_school_mail_with_no_day_to_come_that_says_something_on_when_stays_here_and_is_said_when_called_off_or_moved(s, text, said):
    """0.29.22: only the called off or moved ones reach him; the rest of "undated" is in the log."""
    arrives(s, "A note from school", text)
    line = f"{UNDATED}A note from school\nFrom: Maple School &lt;office@maple.example&gt;\n\nNone of this went on a calendar."
    assert s.engine.asked == [] and told(s) == ([(line, [])] if said else []) and kept(s) == ([] if said else [(line, [])])


BELOW = ("<b>Only a part of this email that isn't sent to be read gives a day, such as a quoted email, a signature or a "
         "video call's details:</b> ")


@pytest.mark.parametrize("subject, frm, name, asked, days", [
    ("Re: School play", OFFICE, "Maple School", "Is it on Nov 9?", "\nIt writes Mon Nov 9."), ("Re: School play", OFFICE, "Maple School", "Is it Monday?", ""),
    ("Re: Our order", "orders@shop.example", "Shop", "Is it on Nov 9?", "\nIt writes Mon Nov 9."),
    ("Re: Our order", "orders@shop.example", "Shop", "Will it come by 2026-11-09?", "\nIt writes Mon Nov 9."),
    ("Re: Our order", "orders@shop.example", "Shop", "Is it Monday the 9th?", "\nIt writes Mon Nov 9."),
    ("Re: Our order", "orders@shop.example", "Shop", "Will it come within 30 days?", ""), ("Re: Our order", "orders@shop.example", "Shop", "Is it Friday?", "")])
def test_a_reply_whose_only_day_is_in_the_mail_it_quotes_stays_here_and_is_said_only_from_school(s, subject, frm, name, asked, days):
    """0.29.22: from school, with a day to come, he's told; from anyone else, or with no day code can name, only the log."""
    arrives(s, subject, f"Yes, that one!\n\nOn Mon, Oct 19, Ana wrote:\n> {asked}", frm=frm, name=name, hello="Hi Dana,")
    line = (f"{BELOW}{subject}\nFrom: {name} &lt;{frm}&gt;{days}\n\nNone of this went on a calendar.", [])
    said = frm == OFFICE and bool(days)
    assert s.engine.asked == [] and told(s) == [line] * said and kept(s) == [line] * (not said)


def test_a_mail_not_about_school_whose_only_day_is_beside_a_video_calls_link_is_only_logged(s):
    arrives(s, "Your appointment", "Your visit is Monday at https://zoom.us/j/8123?pwd=lilac7.", frm="desk@clinic.example", name="Desk", hello="Hi Dana,")
    [(said, buttons)] = kept(s)
    assert s.engine.asked == [] and not buttons and said.startswith(f"{BELOW}Your appointment\n") and "lilac7" not in said and told(s) == []


@pytest.mark.parametrize("text", [
    "Return it within 30 days.", "Your plan renews June 10.", "It expires in 2 weeks.", "Yours until 11.12.2026.", "Return it by Friday."])
def test_a_mail_not_about_school_with_any_sign_of_a_day_is_still_read(s, text):
    arrives(s, "Your order", text, frm="orders@shop.example", name="Shop", hello="Hi Dana,")
    assert s.engine.asked == ["Your order"]


@pytest.mark.parametrize("subject, text, frm", [
    ("School news, October 21, 2026", "This week\u2019s newsletter is here.\nOct 21\nHave a great weekend!", OFFICE),
    ("Your order", "Everything is half off today and all next week.", "orders@shop.example")])
def test_a_newsletters_own_date_a_wish_and_a_shop_get_no_line(s, subject, text, frm):
    arrives(s, subject, text, frm=frm, name="Hats", hello="Hello all," if frm == OFFICE else "Hi Dana,")
    assert s.engine.asked == [] and told(s) == []


@pytest.mark.parametrize("word", [
    "absent", "tardy", "tardiness", "behind in reading", "failing", "failed work", "missing work", "struggling", "test scores", "low scores",
    "her score", "grades", "accommodations", "tutoring", "a concern", "concerns", "worries", "upset", "a fight", "how they fought", "lice",
    "an IEP", "a 504 plan", "ill", "her behavior", "an evaluation", "conduct", "detention", "counselor", "counsel", "custody", "her report card",
    "her attendance", "Rae\u2019s assessment", "assessment results", "a disorder", "a disability", "an unpaid bill", "what is owed", "your daughter", "your child", "the nurse", "her health"])
def test_a_private_word_keeps_a_school_mail_here_even_one_to_all_families_with_a_day_in_it(s, word):
    arrives(s, "School news", f"The play is Nov 9. A word about {word}.", item("Play", "2026-11-09"))
    assert s.engine.asked == [] and family(s) == []
    [(text, buttons)] = told_or_kept(s)
    assert text == ("<b>Not read, as it has something private in it:</b> School news\nFrom: Maple School "
                    "&lt;office@maple.example&gt;\nIt writes Mon Nov 9.\n\nNone of this went on a calendar.") and not buttons
    tick(s, hours=2)
    assert told_or_kept(s) == []                                            # said once


def test_a_school_mail_with_a_private_word_that_says_a_thing_is_cancelled_is_said(s):
    """0.29.22: kept here for a private word, it is still said, as before, so a cancellation in it reaches him."""
    arrives(s, "School news", "The play on Nov 9 is cancelled. A word about the nurse.", item("Play", "2026-11-09"))
    assert s.engine.asked == [] and family(s) == [] and kept(s) == []
    [(text, buttons)] = told(s)
    assert text == ("<b>Not read, as it has something private in it:</b> School news\nFrom: Maple School "
                    "&lt;office@maple.example&gt;\nIt writes Mon Nov 9.\n\nNone of this went on a calendar.") and not buttons


@pytest.mark.parametrize("sender, subject, text", [
    (f"School <{OFFICE}>", "School news", "Attendance day is Nov 9, behind the gym, for grades K-5. Your attendance counts."),
    (f"School <{OFFICE}>", "School news", "The math assessment is Nov 9. If you are changing your attendance, use the form.")])
def test_an_everyday_use_of_such_a_word_is_not_private(sender, subject, text):
    assert mail_gate.about_school(sender, subject, text) and not mail_gate.private(text)


@pytest.mark.parametrize("children, asked", [("", []), ("Wren", ["Your appointment"])])
def test_a_private_word_keeps_any_mail_here_until_the_childrens_names_are_in_the_option(s, children, asked):
    t.options(s, children=children)
    arrives(s, "Your appointment", "Rae has a therapy visit Nov 9.", frm="desk@clinic.example", name="Desk", hello="Hi Dana,")
    assert s.engine.asked == asked and ("Not read, as it has something private in it:</b> Your appointment" in str(told_or_kept(s))) is not bool(asked)


# -- to one family, or to many ----------------------------------------------------------------------------------------

@pytest.mark.parametrize("hello, many", [
    ("Good morning Grade 2 families -", True), ("Dear Maple School Parents:", True), ("Hello Room 4 & Room 5 families!", True),
    ("Dear parents of Grade 2,", True), ("Hello all families,", True), ("Hi everyone in Room 4,", True), ("Dear second grade parents,", True),
    ("Hello all MPLS families!", True), ("Dear families of the Maple School,", True), ("Dear ORTIZ families,", False), ("DEAR ORTIZ FAMILIES,", False), ("Maple School\nNews, no. 7\n\nDear class families,", True),
    # to one child's two parents, to a few, or nothing that says
    ("Dear families,", False), ("Dear parents,", False), ("Dear Parents and Guardians,", False), ("Hello all", False), ("Hi everyone!", False),
    ("Dear friends,", False), ("Dear Room 4 friends,", False), ("Hi folks,", False), ("Dear Lane and Ortiz families,", False), ("Dear parents of Rae,", False), ("DEAR RAE FAMILIES,", False),
    ("Dear parents of Grade 2 student Rae,", False), ("Dear Grade 2 parent,", False), ("Dear Rae\u2019s Grade 2 parents,", False), ("Dear LANE parents,", False),
    ("Hi Dana,", False), ("Dear Mr. and Mrs. Lane,", False), ("Hello,", False), ("", False), ("Hi Dana and all,", False), ("Dear Lane family,", False),
    ("Dear Rae's parents,", False), ("Dear Rae\u2019s parents,", False), ("Hello! Everyone did well.", False), ("All students read.", False),
    ("Hi Dana,\nHello Grade 2 families, it said.", False), ("Hello all of you who came", False), ("a\nb\nc\nd\ne\nDear Grade 2 families,", False)])
def test_only_a_greeting_that_names_a_group_says_a_mail_was_written_to_many(hello, many):
    assert mail_gate.many(f"{hello}\nHat day is Nov 9.") is many


@pytest.mark.parametrize("subject, text, frm, days", [
    ("A note", "We had a rough time at recess. Can we talk Monday?", TEACHER, ""),
    ("Hello", "Not like herself lately. Could we meet Nov 9?", TEACHER, "\nIt writes Mon Nov 9."),
    ("Hats", "The friendships in class are hard right now. Call me tomorrow?", OFFICE, "\nIt writes Thu Oct 22."),
    ("A quick chat", "It's about reading in class. Could the teacher call you Nov 9?", "someone@else.example", "\nIt writes Mon Nov 9."),
    ("Meeting", "The third grade teacher would like to meet Nov 9.", "someone@else.example", "\nIt writes Mon Nov 9.")])
@pytest.mark.parametrize("hello", ["Hi Dana,", "", "Dear parents,", "Hi all,"])
def test_a_school_mail_to_one_family_never_leaves_with_no_private_word_in_it_and_is_said_with_its_day(s, monkeypatch, subject, text, frm, days, hello):
    monkeypatch.setattr(mail_dates, "picked", lambda *a: True)
    arrives(s, subject, text, frm=frm, name="R Lane", hello=hello)
    [(said, buttons)] = told_or_kept(s)
    assert s.engine.asked == [] and not buttons and family(s) == []
    assert said.startswith(f"<b>This email from school or about a child isn't plainly to all families, so it wasn't sent to be read:</b> {subject}\nFrom: R Lane ")
    assert said.endswith(f"{days}\n\nNone of this went on a calendar.")


@pytest.mark.parametrize("subject, text", [
    ("Health notice", "A fever, so home until Nov 9."), ("From the nurse", "A bump at recess: watch for a concussion. Back Monday."),
    ("Health Office", "Bring the medication by Nov 9.")])
def test_a_school_nurses_note_never_leaves_even_to_all_families(s, subject, text):
    arrives(s, subject, text, name="Maple Health Office")
    [(said, _)] = told_or_kept(s)
    assert s.engine.asked == [] and said.startswith(f"<b>Not read, as it has something private in it:</b> {subject}\n")


@pytest.mark.parametrize("subject, text, frm", [
    ("School news", "Thanks to Wren for the hats. The play is Nov 9.", OFFICE), ("Wren's appointment", "See you Nov 9.", "desk@clinic.example"),
    ("Your appointment", "This is for OTIS on Nov 9.", "desk@clinic.example")])
def test_a_mail_that_names_one_of_the_children_never_leaves_even_to_many_and_whoever_sent_it(s, subject, text, frm):
    arrives(s, subject, text, frm=frm, name="Desk", hello="Hello Room 4 families!" if frm == OFFICE else "Hello all,")
    [(said, buttons)] = told_or_kept(s)
    assert s.engine.asked == [] and not buttons and said.endswith("\nIt writes Mon Nov 9.\n\nNone of this went on a calendar.")
    assert said.startswith(f"<b>This email names one of your children, so it wasn't sent to be read:</b> {subject}\n")


def test_a_longer_form_of_a_childs_name_counts_and_a_name_inside_a_word_does_not(s):
    arrives(s, "School news", "Thanks to Wrennie. The play is Nov 9.")
    arrives(s, "School play", "The siren and the biotisle come up on Nov 9.")
    assert s.engine.asked == ["School play"]


@pytest.mark.parametrize("subject, text, frm", [
    ("Hats", "Hats are due Nov 9.", "office@lincolnschool.example"), ("Hats", "Hats are due Nov 9.", "office@maple.k12.example"),
    ("Your visit", "The pediatric desk moved upstairs. See you Nov 9.", "desk@clinic.example"), ("Your visit", "See you Nov 9.", "desk@paediatrics.example"),
    ("Your visit", "Speech therapy is on Nov 9.", "desk@clinic.example"), ("Your visit", "The occupational therapist is in on Nov 9.", "desk@clinic.example"),
    ("Your visit", "Speech and occupational therapy start Nov 9.", "desk@clinic.example"), ("Your visit", "The speech-language pathologist is in on Nov 9.", "desk@clinic.example"),
    ("The IEP", "Can we meet Nov 9?", "desk@clinic.example"), ("The 504 plan", "Can we meet Nov 9?", "desk@clinic.example"),
    ("Your visit", "The evaluation is on Nov 9. Bring the child's hat.", "desk@clinic.example"), ("Evaluation", "See the kids Nov 9.", "desk@clinic.example")])
def test_a_mail_plainly_about_a_child_takes_both_locks_whoever_sent_it_and_with_the_names_in_the_option(s, monkeypatch, subject, text, frm):
    monkeypatch.setattr(mail_dates, "picked", lambda *a: True)
    arrives(s, subject, text, item("Visit", "2026-11-09"), frm=frm, name="Desk", hello="Hi Dana,")
    [(first, _)] = told_or_kept(s)
    arrives(s, subject, text + " It was a fever.", item("Visit", "2026-11-09"), frm=frm, name="Desk", hello="Dear Room 4 families,")
    tick(s, hours=24)
    [(second, _)] = told_or_kept(s)
    assert s.engine.asked == [] and ("isn't plainly to all families" in first or "something private in it" in first)
    assert "something private in it" in second and "\nIt writes Mon Nov 9." in first and "\nIt writes Mon Nov 9." in second


@pytest.mark.parametrize("text", [
    "Your therapy visit is Nov 9.", "The therapist will see you Nov 9.", "Your evaluation is Nov 9.", "Your doctor will see you Nov 9.",
    "The dentist will see you Nov 9. Tell us if you were ill.", "Your payment is overdue. Pay by Nov 9.", "The hospital has you down for Nov 9."])
def test_his_own_appointments_and_bills_still_go_on_his_calendar_whatever_private_word_they_have(s, text):
    arrives(s, "Your appointment", text, item("Clinic visit", "2026-11-09", "10:00", kind="appointment", school=False), frm="desk@clinic.example", name="Desk", hello="Hi Dana,")
    [(said, _)] = told(s)
    assert s.engine.asked == ["Your appointment"] and said.startswith("<b>From your mail, on your Gmail calendar:</b>\nMon Nov 9 at 10:00 AM: Appt: Clinic visit\n")


# Sent to nobody: each of these is about one child, one family or a few.
@pytest.mark.parametrize("subject, text", [
    ("A note", "Dear parents,\nReading has been slow. Can we meet Nov 9?"), ("Hello", "Hi all,\nA rough week at recess. Could you both come Nov 9?"),
    ("A note", "Hello everyone,\nThe friendships are hard right now. Call me Monday."), ("Meeting", "Dear Lane and Ortiz families,\nLet's meet Nov 9 on lunch."),
    ("Meeting", "Hi Dana and Sam,\nCan we talk Nov 9?"), ("Meeting", "Dear parents of Rae,\nPlease come in Nov 9."), ("Meeting", "Dear families,\nPlease come in Nov 9."),
    ("Notice", "Dear Grade 2 parents,\nWrennie has not paid for lunch. Please settle by Nov 9."), ("Notice", "Dear Grade 2 parents,\nOne of you is behind in reading. Meet Nov 9."),
    ("Notice", "Dear Room 4 families,\nThree of you have missing work due Nov 9."), ("Notice", "Dear Room 4 parents,\nThere was a fever going round. Back Nov 9."),
    ("Notice", "Dear Room 4 parents,\nAn incident on the bus will be discussed Nov 9."), ("Notice", "Dear Room 4 parents,\nThe custody papers are due Nov 9."),
    ("Notice", "Dear Room 4 parents,\nYour lunch account is past due. Pay by Nov 9."), ("Grades", "Dear Room 4 parents,\nThe low scores will be talked over Nov 9."),
    ("Notice", "Dear Room 4 parents,\nI have a concern to share Nov 9."), ("Alert", "Your student was marked absent. Reply by Nov 9."),
    ("Appointment", "Hi Dana,\nOtis did well. Next therapy visit is Nov 9."), ("Session", "Hi Dana,\nWren's next session is Nov 9."),
    ("Play", "Dear Room 4 parents,\nYour son has a part in the play Nov 9.")])
def test_twenty_mails_on_one_child_or_a_few_all_stay(s, subject, text):
    arrives(s, subject, text, hello="")
    [(said, _)] = told_or_kept(s)
    assert s.engine.asked == [] and f"</b> {subject}\n" in said


@pytest.mark.parametrize("day", ["9 Nov", "11/9/26", "2026-11-09", "9.11.2026", "Monday the 9th", "on the 9th", "a week from Friday",
                                 "the second Tuesday in November", "Nov 9-11", "within 30 days"])
def test_ten_odd_ways_to_write_a_day_are_read_in_a_mail_to_many_and_said_when_only_quoted(s, day):
    arrives(s, "School news", f"The fair is {day}.")
    arrives(s, "Your order", f"It comes {day}.", frm="orders@shop.example", name="Shop", hello="Hi Dana,")
    assert s.engine.asked == ["School news", "Your order"] and told_or_kept(s) == []
    arrives(s, "Re: Your order", f"Yes.\n\nOn Mon, Oct 19, Ana wrote:\n> It comes {day}.", frm="orders@shop.example", name="Shop", hello="")
    assert len(s.engine.asked) == 2 and told_or_kept(s)[0][0].startswith(f"{BELOW}Re: Your order\n")


def test_a_weekday_with_a_number_code_cannot_place_is_read_and_said_when_only_quoted(s):
    for n, day in enumerate(("Tuesday the 9th", "Monday the 9", "Saturday the 9th"), 1):     # not that weekday, no suffix, 80 days off
        arrives(s, f"School news {n}", f"The fair is {day}.")
        assert s.engine.asked[-1] == f"School news {n}" and told_or_kept(s) == []
        arrives(s, f"Re: Your order {n}", f"Yes.\n\nOn Mon, Oct 19, Ana wrote:\n> It comes {day}.", frm=f"orders{chr(64)}shop.example", name="Shop", hello="")
        assert len(s.engine.asked) == n and told_or_kept(s)[0][0].startswith(f"{BELOW}Re: Your order {n}\n")


def test_with_no_childrens_names_in_the_option_no_school_mail_leaves_and_he_is_told_once_a_week(s):
    t.options(s, children="")
    for n in range(3):
        arrives(s, f"School news {n}", CONCERT_TEXT, CONCERT)
    arrives(s, "Your order", "It comes Nov 9.", frm="orders@shop.example", name="Shop", hello="")
    assert s.engine.asked == ["Your order"]                             # other mail is read as before
    [(said, buttons)] = told(s)
    assert not buttons and said.endswith(
        "What are your children's first names? They go in this App's option <b>children</b>. Until then email with a school word or a "
        "private word stays on the Pi, unread, and nothing from it goes on a calendar. One with neither can still be sent.")
    tick(s, days=6)
    arrives(s, "School news 4", CONCERT_TEXT, CONCERT)
    assert told(s) == []
    tick(s, days=1)
    arrives(s, "School news 5", CONCERT_TEXT, CONCERT)
    assert len(told(s)) == 1
    t.options(s)
    arrives(s, "School news 6", CONCERT_TEXT, CONCERT)
    assert s.engine.asked == ["Your order", "School news 6"]


def test_the_childrens_names_are_never_shown_or_logged(s, caplog):
    caplog.set_level("DEBUG")
    arrives(s, "School news", "Rae and Wren sing on Nov 9.", hello="Hi Dana,")
    assert "Wren" not in str(told(s)) and "Wren" not in caplog.text and "Otis" not in caplog.text


def test_a_childs_name_in_the_subject_of_mail_kept_here_never_reaches_the_log(s, caplog):
    caplog.set_level("DEBUG")
    arrives(s, "Wren and the picnic", "Dear Room 4 families,\nThe picnic is next Friday.", hello="")   # 0.29.23: a day in words, said
    arrives(s, "Otis at the nurse", "Dear Room 4 families,\nThe nurse will call on Nov 9.", hello="")
    [(said, _)] = told(s)
    assert kept(s) == [] and f"<b>{school_dates._WHY['named']}:</b> Wren and the picnic\n" in said and "Otis" not in said
    tick(s, hours=24)
    [(said, _)] = told(s)                                           # 0.29.22: a private one is said to him, as before
    assert said.startswith(f"<b>{school_dates._WHY['private']}:</b> Otis at the nurse\n") and "Wren" not in said
    assert "Wren" not in caplog.text and "Otis" not in caplog.text


def kept_here(why, subject, own):
    """An email Harness keeps here for why, as _unread makes its entry, held as a read holds it. One with no day at all never
    gets this far from the mailbox (nothing to read), so the quiet path is driven from here: it has no day words, or only gone by."""
    m = mail_dates.Message(1, "<1@store.example>", OFFICE, subject, SENT, own=own, school=True, withheld=why == "named")
    return mail_dates._unread(why, m, ())


def test_a_childs_name_in_the_subject_of_mail_that_is_only_logged_never_reaches_the_log(s, caplog):
    caplog.set_level("DEBUG")
    t.keep(s, kept_here("named", "Wren and the picnic", "Dear Room 4 families,\nThe picnic was lovely."))    # no day in words
    tick(s)
    assert told(s) == [] and len(t.quiet_lines(caplog)) == 1
    assert "Wren" not in caplog.text and "(subject withheld)" in caplog.text


OFF = "Unfortunately the winter concert is cancelled this year. Bring a smile. {} is still {:%b} {}."


def off(s, subject, what, day):
    """A school email that says something is called off and gives another day: its line is said (0.29.22), as before."""
    arrives(s, subject, OFF.format(what, day, day.day), item(what, day.isoformat()))
    return [x for x, b in told_or_kept(s) if not b]


def test_a_days_lines_come_as_one_message_but_one_for_today_or_tomorrow_at_once(s):
    assert len(off(s, "Hats news", "Hat day", date(2026, 11, 9))) == 1                # the day's first
    assert off(s, "Shoes news", "Shoe day", date(2026, 11, 10)) == [] and off(s, "Coats news", "Coat day", date(2026, 11, 12)) == []
    [said] = off(s, "Rain news", "Rain day", date(2026, 10, 22))                       # tomorrow: at once
    assert ":</b> Rain news\n" in said
    tick(s, hours=24)
    [(said, buttons)] = [x for x in told_or_kept(s) if "called off" in x[0]]
    assert not buttons and said.count("<b>") == 2 and ":</b> Shoes news\n" in said and ":</b> Coats news\n" in said
    assert "It writes Tue Nov 10." in said and "It writes Thu Nov 12." in said and "None of this" not in said


def test_a_days_lines_in_words_code_cant_place_are_said_not_only_logged(s):
    for subject, text in (("Hats", "Can we talk next Friday?"), ("Rain", "Can we talk next Monday?")):     # 0.29.23: said, not logged
        arrives(s, subject, text, hello="Hi Dana,")
        [(said, _)] = told(s)
        assert f"<b>{school_dates._WHY['one']}:</b> {subject}\n" in said and kept(s) == []
    tick(s, hours=24)
    assert told_or_kept(s) == []


def test_a_days_lines_that_are_only_logged_are_logged_at_once_and_never_said(s, caplog):
    caplog.set_level("INFO", logger="harness.school_dates")
    t.keep(s, kept_here("one", "Hats", "Dear Juniper family,\nThanks for the hats."))                    # no day in words
    tick(s)
    [line], [(logged, _)] = t.quiet_lines(caplog), kept(s)                                                 # at once
    assert "Hats" in line and ":</b> Hats\n" in logged and told(s) == []
    tick(s, hours=24)
    assert told_or_kept(s) == [] and len(t.quiet_lines(caplog)) == 1


@pytest.mark.parametrize("text, said", [
    ("Hat day is this weekend.", True), ("Bring it on the 12th.", True), ("Bring it on Friday.", True), ("The play is tonight.", True),
    ("See you next week.", True), ("Hats the day after tomorrow.", True), ("The picnic is next Friday.", True), ("Wear red tomorrow.", True),
    ("The office is on the 2nd floor.", False), ("Rae is in the 5th grade.", False), ("It rained last Friday.", False),
    ("Thanks for coming today.", False), ("Call any time.", False), ("The picnic was lovely.", False)])
def test_soon_counts_a_day_in_words_still_to_come_and_not_one_gone_by(text, said):
    assert mail_gate.soon("Hello", text, SENT) is said


def test_a_school_mail_that_says_a_thing_is_cancelled_with_no_day_is_said_at_once(s):
    s.ledger.set_meta("mail_unread_folded", "2026-10-21")                          # the day's one message is out
    arrives(s, "Play", "The play is cancelled.", hello="Hi Dana,")
    assert told(s) == [(f"{UNDATED}Play\nFrom: Maple School &lt;office@maple.example&gt;\n\nNone of this went on a calendar.", [])]
    assert kept(s) == []


def test_many_lines_waiting_are_all_said(s):
    s.ledger.set_meta("mail_unread_folded", "2026-10-21")
    for n in range(12):
        off(s, f"Hats number {n} " + "for the winter play and the long walk after it" * 2, f"Hat day {n}", date(2026, 11, 9 + n))
    tick(s, hours=24)
    said = [text for text, _ in told_or_kept(s) if "called off" in text]
    assert len(said) == 3 and all(len(x) <= 2000 for x in said) and all(f"Hats number {n} " in "".join(said) for n in range(12))


# -- a date that isn't sure ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("line, before, after", [
    ("Dec 10: Winter concert, providing the hall is free", "", ""), ("Dec 10: Winter concert (tentative)", "", ""), ("Dec 10: Winter concert, TBC", "", ""),
    ("Dec 10: Winter concert if the hall is free", "", ""), ("Dec 10: Winter concert, weather permitting", "", ""), ("Dec 10: Winter concert, may move", "", ""),
    ("Dec 10: Winter concert, to be confirmed", "", ""), ("Dec 10: Winter concert, rain date later", "", ""), ("Dec 10: Winter concert unless it snows", "", ""),
    ("Dec 10: Winter concert", "Tentative dates:", ""), ("Dec 10: Winter concert", "If the hall is free:", ""),
    ("Dec 10: Winter concert", "", "All dates may change."), ("Dec 10: Winter concert", "", "The concert depends on the hall."),
    ("Dec 10: Winter concert", "", "The concert is in the gym. It is on only if the hall is free."),
    ("Dec 10: Winter concert", "We hope to hold a concert.", ""), ("Dec 10: Winter concert", "Pending approval", ""),
    ("Dec 10: Winter concert", "", "Weather permitting."), ("Dec 10: Winter concert", "", "It should be fun."), ("Dec 10: Winter concert", "", "Awaiting the hall."),
    ("Dec 10: Winter concert", "", "It is not yet booked."), ("Dec 10: Winter concert", "", "The hall is not confirmed."),
    ("Dec 10: Winter concert, contingent on the hall", "", ""), ("Dec 10: Winter concert, pencilled in", "", ""),
    ("Dec 10: Winter concert, T B C", "", ""), ("Dec 10: Winter concert", "", "It is not\nyet booked.")])
def test_a_condition_anywhere_in_the_mail_is_put_to_the_second_reader_and_asks_when_it_says_so(s, line, before, after):
    s.second.opens = [""]                                               # yes to each it's asked about; to none, it would go on
    text = "\n\n".join(x for x in (before, f"Oct 1: Acorn hunt\n{line}\nOct 2: Cider stand", after) if x)
    arrives(s, "Maple School news", text, item("Winter concert", "2026-12-10"))
    [(_, buttons)] = told(s)
    assert family(s) == [] and buttons == ["Apply", "Leave it"]


def test_a_school_date_with_a_conditional_subject_asks(s):
    s.second.opens = ["tentative"]
    arrives(s, "Maple School news, tentative", CONCERT_TEXT, CONCERT)
    [(_, buttons)] = told(s)
    assert family(s) == [] and buttons == ["Apply", "Leave it"]


@pytest.mark.parametrize("after", ["Hats are on sale.", "Hat day was Oct 5.", "Hat day was May 5.", ""])
def test_a_mail_with_nothing_conditional_in_it_still_goes_on_family(s, after):
    arrives(s, "Maple School news", f"Oct 1: Acorn hunt\nDec 10: Winter concert\nOct 2: Cider stand\n\n{after}", item("Winter concert", "2026-12-10"))
    [(_, buttons)] = told(s)
    assert len(family(s)) == 1 and buttons == ["Undo"]


def test_a_date_in_a_mail_longer_than_what_is_sent_asks(s):
    arrives(s, "Maple School news", CONCERT_TEXT + "\n\n" + "Hats are on sale.\n" * 400, CONCERT)
    [(_, buttons)] = told(s)
    assert family(s) == [] and buttons == ["Apply", "Leave it"]


def test_every_other_part_of_the_road_to_family_stands(s):
    arrives(s, "Maple School news", CONCERT_TEXT, CONCERT)
    assert family(s) == PUT and [b for _, b in told(s)] == [["Undo"]]


@pytest.mark.parametrize("subject, frm", [("A note from school", OFFICE), ("Your appointment", "desk@clinic.example"), ("Hello", TEACHER)])
def test_a_mail_with_no_day_to_come_never_leaves_whoever_sent_it_and_whatever_its_subject(s, subject, frm):
    arrives(s, subject, "Rae has been quiet and was picked up early on Oct 19. Call me when you can.", frm=frm)
    assert s.engine.asked == [] and told(s) == []


def spy(s, monkeypatch):
    """Everything the model is sent."""
    sent, real = [], s.engine.complete
    monkeypatch.setattr(s.engine, "complete", lambda **k: sent.append(k["user"]) or real(**k))
    return sent


NOTICE = ("This message is intended only for the person named above. If you received this email in error, please tell "
          "sender@old.example at once.")


@pytest.mark.parametrize("kind", ["plain", "html"])
def test_only_the_subject_and_its_own_words_are_sent(s, monkeypatch, kind):
    sent = spy(s, monkeypatch)
    lines = ["Dear families,", CONCERT_TEXT, "Sign up at https://maple.example/s?child=77 or write to desk@maple.example.", "",
             NOTICE, "", "Warmly,", "Rosa Lane", "Room 4", "555-010-0199"]
    text = "\n".join(lines) if kind == "plain" else "".join(f"<p>{x}</p>" for x in lines)
    arrives(s, "Maple School news", text, CONCERT, name="Rosa Lane", kind=kind)
    assert sent
    for user in sent:
        assert CONCERT_TEXT in user and "Subject: Maple School news" in user and "Sign up at (link) or write to (address)" in user
        assert not [x for x in ("Rosa", "@", "http", "child=77", "Room 4", "0199", "in error", "From:") if x in user]


@pytest.mark.parametrize("rest, asks", [
    ("-- \nMs. Lane\nRoom 4", True), ("Thanks,\nMs. Lane", True), ("Thanks,", False), ("> Can you tell me when the concert is?", True),
    ("On Mon, Oct 19, Ana wrote:\n> When is it?\n> I heard it may move to another night.", True),
    ("> ok", True), (NOTICE, True), ("Yesterday's note was sent in error\nas you know", True)])
def test_what_is_cut_off_is_not_sent_and_asks_when_it_says_something(s, monkeypatch, rest, asks):
    sent = spy(s, monkeypatch)
    arrives(s, "Maple School news", f"{CONCERT_TEXT}\n\n{rest}", CONCERT)
    assert sent and not [x for x in ("Lane", "Ana", "Room 4", "Dec 17", "off until", "tell me") if x in "".join(sent)]
    assert mail_gate.own(f"{CONCERT_TEXT}\n\n{rest}")[1] is asks


@pytest.mark.parametrize("rest, asks", [
    ("Warmly,", False), ("> The concert is off until we hear more.", True)])
def test_a_date_asks_when_what_was_cut_off_says_something(s, rest, asks):
    arrives(s, "Maple School news", f"{CONCERT_TEXT}\n\n{rest}", CONCERT)
    assert (family(s) == []) is asks and [b for _, b in told(s)] == [["Apply", "Leave it"] if asks else ["Undo"]]


@pytest.mark.parametrize("rest, asks", [
    ("<p>Hats on</p>", False), ("<p><s>Hats on</s></p>", True), ("<p style='text-decoration: line-through'>Hats on</p>", True)])
def test_a_mail_with_anything_struck_through_asks(s, rest, asks):
    rows = f"<p>{CONCERT_TEXT}</p>"
    arrives(s, "Maple School news", rows + rest, CONCERT, kind="html")
    assert (family(s) == []) is asks and [b for _, b in told(s)] == [["Apply", "Leave it"] if asks else ["Undo"]]


CALLS = [
    "Join at https://us02web.zoom.us/j/81234567890?pwd=lilac7 on the night.", "Meeting ID: 812 3456 7890", "Passcode: lilac7",
    "Passcode:\nlilac7", "Meeting ID\n812 3456 7890", "The link is meet.google.com/abc-defg-hij and it opens at 6.",
    "Dial in on 555-010-0199, PIN 81234567.", "One tap mobile +15550100199,,81234567890#",
    "If you would rather watch from home, use the meeting ID that ends\nthis line, 812 3456 7890. Bring a hat."]


@pytest.mark.parametrize("kind", ["plain", "html"])
@pytest.mark.parametrize("call", CALLS)
def test_a_video_calls_link_or_passcode_never_leaves_and_the_date_is_read_without_it(s, monkeypatch, call, kind):
    sent, lines = spy(s, monkeypatch), [CONCERT_TEXT, *call.split("\n"), "Hats are welcome."]
    text = "\n".join(lines) if kind == "plain" else "".join(f"<p>{x}</p>" for x in lines)
    arrives(s, "Maple School news. Passcode: lilac7", text, kind=kind)
    [user] = sent
    assert CONCERT_TEXT in user and "Hats are welcome." in user and "Subject: Maple School news.\n" in user
    assert not [x for x in ("lilac7", "81234567", "812 3456", "zoom", "meet.google", "abc-defg") if x in user]


def test_a_passcode_on_the_next_line_of_a_wrapped_sentence_never_leaves():
    text = "If you would rather watch from home, the passcode for that evening's\ncall is lilac7 again. Bring a hat."
    assert mail_gate.own(f"{CONCERT_TEXT}\n{text}")[0] == f"{CONCERT_TEXT}\nBring a hat."


def test_a_day_only_beside_a_video_calls_link_stays_here_and_is_said(s):
    """From school (0.29.22: still said), with no link, number or passcode in it."""
    arrives(s, "School family night", "Join us Nov 9 at https://zoom.us/j/81234567890?pwd=lilac7. Wear a hat.")
    [(said, buttons)] = told(s)
    assert not any(x in said for x in ("zoom", "81234567890", "lilac7", "pwd"))
    assert s.engine.asked == [] and not buttons and said == (
        f"{BELOW}School family night\nFrom: Maple School &lt;office@maple.example&gt;\nIt writes Mon Nov 9.\n\nNone of this went on a calendar.")


def test_a_mail_whose_appointment_needs_an_address_goes_through_the_same_gate(s, monkeypatch):
    """The other place mail is sent from: the look-up of an appointment's own email (_read_again)."""
    sent = spy(s, monkeypatch)
    s.inbox.mail = {1: t.raw(1, "Your appointment", "Rae has been unwell.", "desk@clinic.example"),
                    2: t.raw(2, "Your visit", "See you Nov 9.\n\nWarmly,\nRosa Lane", "desk@clinic.example")}
    ids = [re.search(rb"Message-ID: (\S+)", s.inbox.mail[n])[1].decode() for n in (1, 2)]
    s.md._read_again(None, None, s.engine, tuple(ids), TODAY)
    assert len(sent) == 1 and "See you Nov 9." in sent[0] and "Rosa" not in sent[0] and "clinic" not in sent[0]


# -- when one can't be read ---------------------------------------------------------------------------------------------

def test_a_turned_down_mail_never_skips_an_earlier_one_waiting_to_be_read_again(s):
    """Two mails in one read: the first gets no answer, the second is a teacher's note that stays here."""
    answer, asked = s.engine.complete, []

    def no_answer(**k):
        asked.append(k["user"])
        raise EngineError("retryable", "busy")
    s.engine.complete = no_answer
    s.engine.answers["Maple School news"] = [CONCERT]
    s.inbox.mail = {1: t.raw(1, "Maple School news", CONCERT_TEXT), 2: t.raw(2, "A note from school", "Can we talk on Nov 9?", TEACHER, name="R Lane", hello="")}
    reads(s, 1)
    tick(s)
    assert asked and s.ledger.get_meta("mail_stuck_tries") == "1" and told(s) == []
    s.engine.complete = answer
    reads(s)
    assert s.engine.asked == ["Maple School news"] and "Winter concert" in str(told(s))


@pytest.mark.parametrize("where", ["fetch", "gate", "answer", "structure"])
def test_one_bad_mail_in_the_middle_is_passed_over_and_the_ones_after_it_are_read(s, monkeypatch, where):
    """Whatever goes wrong in it: code that raises on its text or on the model's answer, or a refusal by Gmail."""
    def bad(real, uid):
        def f(*a, **k):
            if uid(*a):
                raise RuntimeError("a part no code can read")
            return real(*a, **k)
        return f
    if where == "gate":
        monkeypatch.setattr(mail_gate, "ahead", bad(mail_gate.ahead, lambda text, *_: "Hats" in text))
    elif where == "answer":
        monkeypatch.setattr(mail_dates, "parse_items", bad(mail_dates.parse_items, lambda out, today, m: m.subject == "Hats"))
    elif where == "fetch":
        monkeypatch.setattr(mail_gate, "own", bad(mail_gate.own, lambda text, subject: subject == "Hats"))
    else:
        real = s.inbox.uid
        monkeypatch.setattr(s.inbox, "uid", lambda command, *a: ("NO", [None]) if command == "FETCH" and a[0] == "2" and "HEADER" not in a[1]
                            else real(command, *a))
    s.engine.answers.update({"Maple School news": [CONCERT], "School play": [item("Play", "2026-11-09")]})
    s.inbox.mail = {1: t.raw(1, "Maple School news", CONCERT_TEXT), 2: t.raw(2, "Hats", "Hat day is Nov 9."),
                    3: t.raw(3, "School play", "The play is Nov 9.")}
    reads(s, 8)
    said = str(told(s))                                             # 0.29.22: from school, still said
    assert [x for x in s.engine.asked if x != "Hats"] == ["Maple School news", "School play"]
    assert "Winter concert" in said and "On: Play" in said and said.count("I couldn't read this email:</b> Hats") == 1


def test_one_bad_mail_does_not_stop_the_look_up_of_the_others(s, monkeypatch):
    sent, own = spy(s, monkeypatch), mail_gate.own
    monkeypatch.setattr(mail_gate, "own", lambda text, subject: own(text, subject) if subject != "Your appointment" else 1 / 0)
    s.inbox.mail = {n: t.raw(n, x, "See you Nov 9.", "desk@clinic.example") for n, x in ((1, "Your appointment"), (2, "Your visit"))}
    s.md._read_again(None, None, s.engine, ("<1@mail.example>", "<2@mail.example>"), TODAY)
    assert len(sent) == 1 and "Your visit" in sent[0]


def fetching(s, monkeypatch, answer):
    """Every whole mail fetched gets `answer` (an error, or what Gmail says) until this is undone."""
    got, uid = [], s.inbox.uid

    def fetch(command, *args):
        if command == "FETCH" and "BODY.PEEK[]" in args[1]:
            got.append(args[0])
            if isinstance(answer, Exception):
                raise answer
            return answer
        return uid(command, *args)
    monkeypatch.setattr(s.inbox, "uid", fetch)
    return got


def test_a_dropped_connection_costs_a_mail_no_try(s, monkeypatch):
    with monkeypatch.context() as m:
        got = fetching(s, m, OSError("reset"))
        arrives(s, "Maple School news", CONCERT_TEXT, CONCERT)
        reads(s, 12)
        assert len(got) > mail_dates.MAX_TRIES and told(s) == []
    s.clock.advance(hours=2)
    reads(s)
    assert s.engine.asked == ["Maple School news"] and "Winter concert" in told(s)[0][0]


def test_a_mail_gmail_wont_give_is_passed_over_after_three_tries_and_said_once(s, monkeypatch):
    with monkeypatch.context() as m:
        got = fetching(s, m, ("NO", [None]))
        arrives(s, "Maple School news", CONCERT_TEXT, CONCERT)
        reads(s, 12)
        assert got == ["1"] * mail_dates.MAX_TRIES
    [(text, buttons)] = told(s)                                     # 0.29.22: from school, still said
    assert "<b>I couldn't read this email:</b> Maple School news\n" in text and not buttons
    assert text.endswith("\n\nNone of this went on a calendar.")
    arrives(s, "School hats", "Hat day is Nov 9.", item("Hat day", "2026-11-09"))
    assert s.engine.asked == ["School hats"]                         # the next one is read


def test_a_mail_the_first_reader_never_answers_on_is_said_with_its_days(s):
    s.engine.complete = lambda **k: (_ for _ in ()).throw(EngineError("retryable", "quota"))
    arrives(s, "Maple School news", CONCERT_TEXT, CONCERT)
    reads(s, 12)
    [(text, _)] = told(s)                                           # 0.29.22: from school, still said
    assert "<b>I couldn't read this email:</b> Maple" in text and "It writes Thu Dec 10.\n\nNone of this went on a calendar." in text
    assert kept(s) == []


def test_a_mail_not_about_school_the_first_reader_never_answers_on_is_only_logged(s):
    s.engine.complete = lambda **k: (_ for _ in ()).throw(EngineError("retryable", "quota"))
    arrives(s, "Your order", "Return it by Nov 9.", frm="orders@shop.example", name="Shop", hello="Hi Dana,")
    reads(s, 12)
    [(text, _)] = kept(s)
    assert "<b>I couldn't read this email:</b> Your order\n" in text and told(s) == []


@pytest.mark.parametrize("subject", ["Your order", "Wren's order"])
def test_a_mail_gmail_wont_give_from_a_sender_not_listed_is_said_as_its_body_never_came(s, monkeypatch, caplog, subject):
    """0.29.22, second round: with no body, "not known" is not "not school": a neutral subject, or one naming a child, is said."""
    caplog.set_level("DEBUG")
    with monkeypatch.context() as m:
        fetching(s, m, ("NO", [None]))
        arrives(s, subject, "The picnic is Nov 9.", frm="pat@mail.example", name="Pat", hello="Hi Dana,")
        reads(s, 12)
    [(text, buttons)] = told(s)
    assert text.endswith(f"<b>I couldn't read this email:</b> {subject}\nFrom: Pat &lt;pat@mail.example&gt;\n\nNone of this went on a calendar.")
    assert not buttons and kept(s) == [] and "Wren" not in caplog.text


def test_a_mail_not_read_at_night_is_said_in_the_morning(s):
    s.clock.advance(hours=13, minutes=30)                           # 10:30 PM
    arrives(s, "School news", "The play is Nov 9. Rae is upset.", item("Play", "2026-11-09"))
    assert told_or_kept(s) == []                                    # it waits, whatever its day (0.29.22: said, as before)
    tick(s, hours=9)
    assert "Not read" in told(s)[0][0] and kept(s) == []


@pytest.mark.parametrize("kind, unit", [
    ("plain", "hat play song "), ("plain", "hat"), ("plain", "12 "), ("plain", "1"), ("plain", " "), ("plain", ","), ("plain", "hat, "), ("plain", "a-b-"),
    ("plain", "\n"), ("plain", "a\n"), ("plain", "today "), ("plain", "6 pm "), ("html", "<"), ("html", "<p "), ("html", "<a"), ("html", "<script>"), ("html", "\n"), ("closed", "<a")])
def test_no_mail_of_the_longest_size_fetched_can_hold_up_the_app(s, kind, unit):
    """With patterns that start over at every word, one took minutes."""
    text = ("Hat day " + unit * mail_dates.MAX_BYTES)[:mail_dates.MAX_BYTES]
    mail = t.raw(1, "Hats", text + ">" * (kind == "closed"), kind="plain" if kind == "plain" else "html")
    start = time.perf_counter()
    own = mail_gate.own(mail_dates.text_of(mail, own=True), "Hats")[0]
    lines = mail_dates.text_of(mail, own=True)
    for words in (own, lines, mail_dates.text_of(mail)):
        mail_gate.ahead(words, SENT, TODAY), mail_gate.private(words), mail_gate.about_school(OFFICE, words, words)
        mail_gate.many(words), mail_gate.title(words), mail_gate._says([words]), school_dates._IF.search(words)
    school_dates.asked(mail_dates.Message(1, "1", OFFICE, "Hats", SENT, lines=lines, own=own[:mail_dates.MAX_TEXT]))
    assert time.perf_counter() - start < 5

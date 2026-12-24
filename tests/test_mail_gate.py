"""What of an email may leave the Pi, and what happens with one no model reads. On test_school_dates.py's rig, over a
fake Gmail. All mail is made up. Today is Wed Oct 21, 2026, 9 AM."""
import re
from datetime import date, datetime

import pytest

import test_school_dates as t
from harness import mail_dates, mail_gate
from harness.engines import EngineError
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_school_dates import CONCERT, CONCERT_TEXT, OFFICE, PUT, TEACHER, family, item, no_network, s, tick, told  # noqa: F401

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
    ("The 9th of November", ["2026-11-09"]), ("See you Monday the 9th.", ["2026-11-09"]), ("Due 2026-11-09", ["2026-11-09"]),
    ("Hat day is Jan 5.", ["2027-01-05"]), ("June 10, 2027", ["2027-06-10"]),
    # none
    ("Rae was out on Oct 19.", []), ("It was today, Oct 21.", []), ("Read pages 10 to 12.", []), ("June 10", []), ("Nov 9, 2025", []), ("Call 555-010-0199 by 4:15.", []), ("You may 9 times.", [])])
def test_a_day_still_to_come_written_as_a_date_counts(text, days):
    assert [d.isoformat() for d in mail_gate.coming(text, TODAY)] == days


@pytest.mark.parametrize("text, days", [
    ("Wear red tomorrow.", ["2026-10-22"]), ("Hats the day after tomorrow", ["2026-10-23"]), ("The play is tonight.", ["2026-10-21"]),
    ("Pick up at noon this afternoon", ["2026-10-21"]), ("The game is today at 6 PM.", ["2026-10-21"]),
    ("The game is today, Oct 21, at 6 PM.", ["2026-10-21"]), ("Hat day is this Friday.", ["2026-10-23"]),
    ("Hat day is this coming Friday.", ["2026-10-23"]), ("Hat day is this Friday, maybe at noon.", ["2026-10-23"]), ("The play is Nov 9, and bring a hat tomorrow.", ["2026-10-22", "2026-11-09"]),
    # which day, code can't tell: it counts as one to come, with no day named for it
    ("We start Monday!", []), ("Bring it Fri or Sat", []), ("Due by next Thursday.", []), ("Book club is on Wednesdays.", []),
    ("Forms are due in two days.", []), ("See you on the 9th.", []), ("Today the game is at 5:15.", ["2026-10-21"])])
def test_a_day_said_in_words_counts_from_the_day_it_was_sent(text, days):
    assert mail_gate.ahead(text, SENT, TODAY) == ([date.fromisoformat(d) for d in days], True)


@pytest.mark.parametrize("text", [
    "Rae was quiet today.", "Rae was out today, Oct 21.", "We met today at 7 AM.", "This morning was fun.", "It rained last Thursday.",
    "It rained this past Monday.", "Rae was out Monday, Oct 19.", "Rae was out on Monday the 19th.", "The kids sat in the sun and wed a tune.",
    "Read by the 3rd grade.", "Yesterday was fun.", "See you next week.", "Have a great weekend!"])
def test_words_for_no_day_to_come_do_not_count(text):
    assert mail_gate.ahead(text, SENT, TODAY) == ([], False)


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
    arrives(s, "Hello", t.rows(CONCERT_TEXT), CONCERT, *t.GONE, frm=TEACHER, name="R Lane", proven=proven)
    [(_, buttons)] = told(s)
    assert buttons[0] == button and family(s) == there


@pytest.mark.parametrize("school", [True, False])
@pytest.mark.parametrize("proven", [True, False])
def test_a_date_from_a_sender_he_lists_asks_first_when_no_word_in_the_mail_says_school(s, school, proven):
    arrives(s, "Hello", "Hat day is tomorrow.", item("Hat day", "2026-10-22", school=school), frm=TEACHER, name="R Lane", proven=proven)
    [(said, buttons)] = told(s)
    assert "Hat day" in said and buttons == ["Apply", "Leave it"] and family(s) == []


def test_a_private_word_counts_in_mail_from_a_sender_he_lists_that_never_says_school(s):
    arrives(s, "A note", "Rae was upset. Can we talk tomorrow?", frm=TEACHER, name="R Lane")
    [(said, buttons)] = told(s)
    assert s.engine.asked == [] and not buttons and said.startswith("<b>Not read, as it has something private about school in it:</b> A note\n")
    assert said.endswith("\nIt writes Thu Oct 22. Nothing from it went on a calendar.")


@pytest.mark.parametrize("text", ["No class today.", "School closes early on Oct 21, as it snows.", "Hats start next week.",
                                  "The play is in two weeks.", "We begin again this week."])
def test_a_school_mail_about_today_or_a_week_with_no_day_to_come_stays_here_and_is_said(s, text):
    arrives(s, "A note from school", text)
    [(said, buttons)] = told(s)
    assert s.engine.asked == [] and not buttons and said == (
        "<b>This school email is about today or a week, but gives no day to come:</b> A note from school\nFrom: Maple School "
        "&lt;office@maple.example&gt;\nNothing from it went on a calendar.")


def test_a_school_reply_whose_only_day_is_in_the_mail_it_quotes_stays_here_and_is_said(s):
    text = "Yes, that one!\n\nOn Mon, Oct 19, Ana wrote:\n> Is it the play on Nov 9?"
    arrives(s, "Re: School play", text)
    [(said, buttons)] = told(s)
    arrives(s, "Re: Our order", text, frm="orders@shop.example", name="Shop")
    assert told(s) == []
    assert s.engine.asked == [] and not buttons and said == (
        "<b>Only the signature or an older email quoted in this one gives a day:</b> Re: School play\nFrom: Maple School "
        "&lt;office@maple.example&gt;\nIt writes Mon Nov 9. Nothing from it went on a calendar.")


@pytest.mark.parametrize("subject, text, frm", [
    ("School news, October 21, 2026", "This week\u2019s newsletter is here.\nOct 21\nHave a great weekend!", OFFICE),
    ("Your order", "Everything is half off today and all next week.", "orders@shop.example")])
def test_a_newsletters_own_date_a_wish_and_a_shop_get_no_line(s, subject, text, frm):
    arrives(s, subject, text, frm=frm, name="Hats")
    assert s.engine.asked == [] and told(s) == []


@pytest.mark.parametrize("word", [
    "absent", "tardy", "behind in reading", "failing", "missing work", "struggling", "test scores", "accommodations",
    "tutoring", "concerns", "upset", "a fight", "lice", "an IEP", "a 504 plan", "ill", "her behavior", "an evaluation", "conduct",
    "detention", "counselor", "custody", "her report card", "her attendance", "Rae\u2019s assessment", "assessment results", "a disorder", "a disability"])
def test_a_private_word_keeps_a_school_mail_here_even_with_a_day_in_it(s, word):
    arrives(s, "School news", f"The play is Nov 9. A word about {word}.", item("Play", "2026-11-09"))
    assert s.engine.asked == [] and family(s) == []
    [(text, buttons)] = told(s)
    assert text == ("<b>Not read, as it has something private about school in it:</b> School news\nFrom: Maple School "
                    "&lt;office@maple.example&gt;\nIt writes Mon Nov 9. Nothing from it went on a calendar.") and not buttons
    tick(s, hours=2)
    assert told(s) == []                                            # said once


@pytest.mark.parametrize("sender, subject, text", [
    ("Shop <orders@shop.example>", "Your order", "A part is missing and ships Nov 9."),          # not about school
    (f"School <{OFFICE}>", "School news", "Attendance day is Nov 9, behind the gym, for grades K-5. Report cards go home."),
    (f"School <{OFFICE}>", "School news", "The math assessment is Nov 9. If you are changing your attendance, use the form."),
    ("Maple Pediatrics <desk@clinic.example>", "Your child's appointment", "The doctor sees you Nov 9.")])
def test_an_everyday_use_of_such_a_word_is_not_private(sender, subject, text):
    assert not (mail_gate.about_school(sender, subject, text) and mail_gate.private(sender, subject, text))


@pytest.mark.parametrize("subject, frm", [("A note from school", OFFICE), ("Your appointment", "desk@clinic.example"), ("Hello", TEACHER)])
def test_a_mail_with_no_day_to_come_never_leaves_whoever_sent_it_and_whatever_its_subject(s, subject, frm):
    arrives(s, subject, "Rae has been quiet and was picked up early on Oct 19. Call me when you can.", frm=frm)
    assert s.engine.asked == [] and told(s) == []


@pytest.mark.parametrize("text", [
    "The winter concert is cancelled.", "Sadly we had to call the concert off.", "The concert won\u2019t be held.", "The play has moved to next week."])
def test_a_school_mail_that_calls_something_off_with_no_day_stays_here_and_is_said(s, text):
    arrives(s, "A note from school", text)
    [(said, buttons)] = told(s)
    assert s.engine.asked == [] and not buttons and said == (
        "<b>This school email says something is off or moved, but not which day:</b> A note from school\nFrom: Maple School "
        "&lt;office@maple.example&gt;\nNothing from it went on a calendar.")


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
    ("-- \nMs. Lane\nRoom 4", False), ("Thanks,\nMs. Lane", False), ("> Can you tell me when the concert is?", True),
    ("On Mon, Oct 19, Ana wrote:\n> When is it?\n> I heard it may move to another night.", True),
    ("-- \nMs. Lane\nThe concert is off until we hear more.", True), ("-- \nMs. Lane\nDec 17", True)])
def test_what_is_cut_off_is_not_sent_and_asks_when_it_says_something(s, monkeypatch, rest, asks):
    sent = spy(s, monkeypatch)
    arrives(s, "Maple School news", f"{CONCERT_TEXT}\n\n{rest}", CONCERT)
    assert sent and not [x for x in ("Lane", "Ana", "Room 4", "Dec 17", "off until", "tell me") if x in "".join(sent)]
    assert mail_gate.own(f"{CONCERT_TEXT}\n\n{rest}")[1] is asks


@pytest.mark.parametrize("rest, asks", [
    ("-- \nMs. Lane\nRoom 4", False), ("-- \nMs. Lane\nThe concert is off until we hear more.", True)])
def test_a_date_in_a_list_asks_when_what_was_cut_off_says_something(s, rest, asks):
    arrives(s, "Maple School news", f"{t.rows(CONCERT_TEXT)}\n\n{rest}", CONCERT, *t.GONE)
    assert (family(s) == []) is asks and [b for _, b in told(s)] == [["Apply", "Leave it"] if asks else ["Undo"]]


@pytest.mark.parametrize("rest, asks", [
    ("<p>Hats on</p>", False), ("<p><s>Hats on</s></p>", True), ("<p style='text-decoration: line-through'>Hats on</p>", True)])
def test_a_mail_with_anything_struck_through_asks(s, rest, asks):
    rows = "".join(f"<p>{x}</p>" for x in t.rows(CONCERT_TEXT).split("\n"))
    arrives(s, "Maple School news", rows + rest, CONCERT, *t.GONE, kind="html")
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
    arrives(s, "School family night", "Join us Nov 9 at https://zoom.us/j/81234567890?pwd=lilac7. Wear a hat.")
    [(said, buttons)] = told(s)
    assert s.engine.asked == [] and not buttons and said == (
        "<b>Its day is in a sentence with a video call's link or passcode, which I don't send to be read:</b> School family night\n"
        "From: Maple School &lt;office@maple.example&gt;\nIt writes Mon Nov 9. Nothing from it went on a calendar.")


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
    s.inbox.mail = {1: t.raw(1, "Maple School news", CONCERT_TEXT), 2: t.raw(2, "A note from school", "Rae was ill.", TEACHER, name="R Lane")}
    reads(s, 1)
    tick(s)
    assert asked and s.ledger.get_meta("mail_stuck_tries") == "1" and told(s) == []
    s.engine.complete = answer
    reads(s)
    assert s.engine.asked == ["Maple School news"] and "Winter concert" in told(s)[0][0]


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
    [(text, buttons)] = told(s)
    assert "<b>I couldn't read this email:</b> Maple School news\n" in text and not buttons
    assert text.endswith("\nNothing from it went on a calendar.")
    arrives(s, "School hats", "Hat day is Nov 9.", item("Hat day", "2026-11-09"))
    assert s.engine.asked == ["School hats"]                         # the next one is read


def test_a_mail_the_first_reader_never_answers_on_is_said_with_its_days(s):
    s.engine.complete = lambda **k: (_ for _ in ()).throw(EngineError("retryable", "quota"))
    arrives(s, "Maple School news", CONCERT_TEXT, CONCERT)
    reads(s, 12)
    [(text, _)] = told(s)
    assert "<b>I couldn't read this email:</b> Maple" in text and "It writes Thu Dec 10. Nothing from it went on a calendar." in text


def test_a_mail_not_read_at_night_is_said_in_the_morning(s):
    s.clock.advance(hours=13, minutes=30)                           # 10:30 PM
    arrives(s, "School news", "The play is Nov 9. Rae is upset.", item("Play", "2026-11-09"))
    assert told(s) == []
    tick(s, hours=9)
    assert "Not read" in told(s)[0][0]

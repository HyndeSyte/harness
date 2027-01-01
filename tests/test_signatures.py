"""The lines a school's sender always has under a signature (signatures.py). On test_school_dates.py's rig, where both readers
are tables. All mail is made up. Today is Wed Oct 21, 2026, 9 AM; each email here is sent a minute after the one before."""
import json
import re
from contextlib import suppress
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from harness import mail_gate
from harness.engines import EngineError
from harness.signatures import KEEP, MAX_LINES, MAX_SENDERS, META, Signatures, shaped
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_mail_gate import NOTICE, arrives, reads, spy
from test_school_dates import TEACHER, family, item, kept, no_network, options, s, told, told_or_kept  # noqa: F401

SIGN = "-- \nMs. Lane\nRoom 4"
FROM = '"Dana Lane" <office@maple.example>'
TODAY = date(2026, 10, 21)


def comes(s, name, under=SIGN, /, *, at=None, **kw):
    """An email with one date, on December 1 to 9, and what is under it. True: it went on Family. False: he was asked."""
    n = len(s.inbox.mail) + 1
    arrives(s, f"{name} news", f"The {name} is on December {n}.\n\n{under}", item(name, f"2026-12-0{n}"),
            sent=f"Wed, 21 Oct 2026 08:{n if at is None else at:02}:00 -0400", **kw)
    [buttons] = [b for _, b in told(s) if b]                                              # a line on a day that was cut off has none
    s.logged_last = [x for x, _ in kept(s)]                                              # 0.29.20: such a line is only logged
    assert buttons in (["Undo"], ["Apply", "Leave it"]) and any(name in x for x in family(s)) == (buttons == ["Undo"])
    return buttons == ["Undo"]


def mail(minute=0, under=("Ms. Lane", "Room 4"), words=None, who="office@maple.example", days=0):
    return SimpleNamespace(proven=who, under=list(under), lines=words or f"Words {minute}",
                           sent=datetime(2026, 10, 21, 8, tzinfo=timezone.utc) + timedelta(days, minutes=minute))


def after(*mails, today=TODAY):
    """What is kept once these were read."""
    kept = Signatures(None, today)
    for m in mails:
        kept.learn(m)
    return kept.text()


def test_a_date_goes_on_once_its_senders_lines_came_before_and_a_new_line_asks(s, monkeypatch):
    sent = spy(s, monkeypatch)
    assert [comes(s, "bake sale"), comes(s, "book fair")] == [False, True]
    assert not comes(s, "art show", f"{SIGN}\n3rd Grade Teacher")
    assert comes(s, "spring play", "Thanks,\n3rd Grade Teacher\n  ROOM   4 ")     # another order, spaces and case
    assert not comes(s, "hat day", "-- \nMs. Lane\nRoom 5")
    assert len(sent) == 5 and s.second.sent and not [x for x in ("Lane", "Room", "ROOM", "3rd") if x in str(sent + s.second.sent)]


@pytest.mark.parametrize("first", [{"frm": TEACHER}, {"proven": False}])
def test_only_mail_proven_to_be_from_the_same_sender_teaches(s, first):
    assert [comes(s, "bake sale", **first), comes(s, "book fair"), comes(s, "art show")] == [False, False, True]


def test_mail_not_proven_or_from_no_listed_sender_gets_and_teaches_nothing(s):
    assert not comes(s, "bake sale", proven=False) and not s.ledger.get_meta(META)
    assert [comes(s, "hat day"), comes(s, "book fair", proven=False)] == [False, False]
    options(s, school_senders=TEACHER)
    kept = s.ledger.get_meta(META)
    assert not comes(s, "school art show", f"{SIGN}\nBuilding B") and s.ledger.get_meta(META) == kept


def test_an_email_read_twice_never_teaches_itself(s):
    comes(s, "bake sale")
    for n in (2, 3):
        s.md._future = None                                                               # nothing on its way
        with s.ledger.tx() as db:
            db.execute("DELETE FROM mail_dates")
            s.ledger.set_meta("mail_last_uid", "", db)
        reads(s, 2)
        assert family(s) == [] and len(s.engine.asked) == n
    told(s)
    assert comes(s, "book fair")


@pytest.mark.parametrize("read, now, known", [
    ([], mail(1), False), ([mail(0)], mail(1), True), ([mail(0)], mail(0), False),
    ([mail(0)], mail(5, words="WORDS  0"), False),                                        # a second copy, sent later
    ([mail(0), mail(5, words="Words 0")], mail(5, words="Words 0"), False),               # both copies, read again
    ([mail(0), mail(1), mail(2)], mail(0), False), ([mail(0), mail(1), mail(2)], mail(1), True),       # all of them again
    ([mail(3)], mail(1), False), ([mail(3), mail(1)], mail(3), True),                     # read out of order
    ([mail(0, ["Ms. Lane"]), mail(1, ["Room 4"])], mail(2), True), ([mail(0, ["Ms. Lane"])], mail(2), False),
    ([mail(0, ["Ms. Lane Room 4"])], mail(2), False), ([mail(0)], mail(1, []), False)])
def test_every_line_needs_an_earlier_different_email(read, now, known):
    assert Signatures(after(*read), TODAY).knows(now) is known


def test_an_email_that_failed_teaches_nothing(s, monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(s.engine, "complete", lambda **k: (_ for _ in ()).throw(EngineError("retryable", "busy")))
        arrives(s, "Hats", f"Hat day is December 2.\n\n{SIGN}")
        reads(s, 4)
    assert "couldn't read this email" in str(told_or_kept(s)) and s.ledger.get_meta("mail_last_uid") == "1" and not s.ledger.get_meta(META)
    assert [comes(s, "book fair"), comes(s, "art show")] == [False, True]


@pytest.mark.parametrize("key", [META, "mail_last_uid"])
def test_what_was_learned_and_the_mark_that_it_was_read_are_saved_together_or_not_at_all(s, monkeypatch, key):
    real, seen = s.ledger.set_meta, []

    def stops(k, value, *db):
        real(k, value, *db)
        if k == key and value:
            seen.append(k)
            raise OSError("the power went")
    monkeypatch.setattr(s.ledger, "set_meta", stops)
    with suppress(OSError):
        arrives(s, "Hats", f"Hat day is December 2.\n\n{SIGN}", item("Hat day", "2026-12-02"))
    assert seen and not s.ledger.get_meta(META) and not s.ledger.get_meta("mail_last_uid")


@pytest.mark.parametrize("line", [
    "The concert is now December 12", "Out on Friday", "See you tomorrow", "Closed the 12th", "Back 12/4", "Closed May 3", "Office shut next week",
    "Closed for Thanksgiving", "The fair is off", "The fair is cancelled", "No school", "Moved to the gym", "No\nschool", "Closed December\n12",
    "> Room 4", "---- Forwarded message ----", "On behalf of Ana, Bo wrote:", "---- Original message ----", NOTICE])
def test_a_line_with_a_day_a_change_a_quote_or_a_notice_asks_however_often_it_came(s, line):
    under = f"{SIGN}\n{line}"
    words, asks, rest, lines = mail_gate.own(f"Hats on.\n{under}")
    assert (words, asks, lines) == ("Hats on.", True, []) and mail_gate.bare(line) in rest
    assert [comes(s, x, under) for x in ("bake sale", "book fair", "art show")] == [False] * 3 and not s.ledger.get_meta(META)


@pytest.mark.parametrize("text, kind", [
    ("Room 4", "plain"),                                                    # the email's own words
    ("On Mon, Oct 19, Ana wrote:\nRoom 4", "plain"), ("From: Ana\nTo: Bo\nSubject: Hats\nRoom 4", "plain"),
    ("<div class='gmail_quote'><p>Room 4</p></div>", "html"), ("Thanks, all of you\nRoom 4", "plain"),
    ("> Hm\n-- \nRoom 4", "plain"), (f"{NOTICE}\n\n-- \nRoom 4", "plain")])
def test_only_what_stood_under_a_signature_and_was_all_that_asked_is_learned(s, text, kind):
    comes(s, "bake sale", text, kind=kind)
    assert not s.ledger.get_meta(META) and not comes(s, "book fair", "-- \nRoom 4")


def test_other_reasons_to_ask_stay_with_a_signature_he_has_had_before(s):
    assert [comes(s, "bake sale"), comes(s, "book fair")] == [False, True]
    for name, before in (("art show", "> When is it?\n\n"), ("spring play", f"{NOTICE}\n\n"), ("hat day", "Bring a coat, " * 500 + "a hat.\n")):
        assert not comes(s, name, before + SIGN)


def cut_off(s):
    """The lines on a day in a part that wasn't sent, since the last email came: only logged (0.29.20)."""
    return [x for x in s.logged_last if "a part that isn't sent to be read gives a day too" in x]


def test_a_known_signature_with_a_day_under_it_asks_teaches_nothing_and_the_day_is_said(s):
    assert [comes(s, "bake sale"), comes(s, "book fair")] == [False, True] and not cut_off(s)
    kept = s.ledger.get_meta(META)
    assert not comes(s, "art show", f"{SIGN}\nThe office is closed December 17")
    [line] = cut_off(s)
    assert "Thu Dec 17" in line and s.ledger.get_meta(META) == kept and comes(s, "spring play")


def test_a_known_signature_clears_nothing_when_the_words_were_cut_for_length_and_a_day_past_the_cut_is_said(s, monkeypatch):
    sent = spy(s, monkeypatch)
    assert [comes(s, "bake sale"), comes(s, "book fair")] == [False, True]
    kept = s.ledger.get_meta(META)
    assert not comes(s, "art show", "Bring a coat, " * 400 + f"a hat.\nThe quilt fair is on December 18.\n\n{SIGN}")
    [line] = cut_off(s)
    assert "Fri Dec 18" in line and "quilt" not in str(sent) and s.ledger.get_meta(META) == kept


def test_an_older_email_with_two_header_lines_under_a_known_signature_asks_and_teaches_nothing(s):
    assert [comes(s, "bake sale"), comes(s, "book fair")] == [False, True]
    kept, older = s.ledger.get_meta(META), f"{SIGN}\nFrom: Ana\nTo: Bo\nBring hats"
    assert [comes(s, x, older) for x in ("art show", "spring play", "hat day")] == [False] * 3 and s.ledger.get_meta(META) == kept


def test_the_lines_under_a_signature_are_in_what_was_taken_out_also_when_they_can_be_learned():
    assert mail_gate.own("Hats on.\n> Hm\n-- \nMs. Lane\nRoom 4") == ("Hats on.", True, "> Hm\n--\nMs. Lane\nRoom 4\n\n", [])
    words, asks, rest, lines = mail_gate.own(f"Hats on.\n{SIGN}\nTo: all")                 # one header line is no older email
    assert (words, asks, lines) == ("Hats on.", True, ["Ms. Lane", "Room 4", "To: all"]) and all(x in rest for x in lines)


def test_only_salted_hashes_are_kept(s):
    comes(s, "bake sale")
    kept = s.ledger.get_meta(META)
    assert not [x for x in ("lane", "room", "door", "maple", "office", "bake") if x in kept.lower()]
    assert set(json.loads(after(mail()))["senders"]).isdisjoint(json.loads(after(mail()))["senders"])
    a, b = json.loads(after(mail(who="a@maple.example"), mail(who="b@maple.example")))["senders"].values()
    assert set(a).isdisjoint(b)                                                           # nor that two have the same line


def test_a_line_is_forgotten_after_a_while_and_only_so_many_are_kept():
    assert Signatures(after(mail()), TODAY + KEEP).knows(mail(1)) and not Signatures(after(mail()), TODAY + KEEP + timedelta(days=1)).knows(mail(1))
    assert not Signatures(after(mail()), TODAY - timedelta(days=1)).knows(mail(1))         # a clock that was wrong
    kept = Signatures(after(mail(0, map(str, range(MAX_LINES))), mail(1, ["0", "new"])), TODAY)
    assert [kept.knows(mail(2, [x])) for x in ("0", "1", "2", "new")] == [True, False, True, True]
    kept = Signatures(after(*(mail(0, who=str(n)) for n in range(MAX_SENDERS)), mail(1, who="0"), mail(1, who="new")), TODAY)
    assert [kept.knows(mail(2, who=x)) for x in ("0", "1", "2", "new")] == [True, False, True, True]


@pytest.mark.parametrize("damage", [
    lambda x: "", lambda x: x[:-9], lambda x: "[]", lambda x: "null", lambda x: re.sub('"salt": "[0-9a-f]+"', '"salt": ""', x), lambda x: x.replace('"salt"', '"s"'),
    lambda x: re.sub(r"\[\d+", "[0", x), lambda x: re.sub(r"\[\d+", "[true", x), lambda x: re.sub(r"\[(\d+)", r"[\1.0", x), lambda x: re.sub(r"\[(\d+)", r'["\1"', x),
    lambda x: x.replace("[17", "[99"), lambda x: re.sub(r', "[0-9a-f]{24}", "2', ', null, "2', x), lambda x: re.sub(r', "[0-9a-f]{24}", "2', ', "None", "2', x),
    lambda x: x.replace("2026-10-21", "20261021"), lambda x: re.sub(r'"[0-9a-f]{24}": \{', '"office": {', x), lambda x: re.sub(r'"[0-9a-f]{24}": \[', '"Room 4": [', x, count=1),
    lambda x: x[:-1] + ', "more": 1}', lambda x: x.replace(": ", ":"), lambda x: x[:-2] + ', "a": 5}}', lambda x: x.replace("[17", '["x", 17'), lambda x: x.replace("2026-10-21", "soon")])
def test_a_memory_that_is_not_just_as_it_was_written_is_an_empty_one(s, damage):
    assert not comes(s, "bake sale")
    broken = damage(s.ledger.get_meta(META))
    assert broken != s.ledger.get_meta(META)
    with s.ledger.tx() as db:
        s.ledger.set_meta(META, broken, db)
    assert Signatures(broken, TODAY).senders == {}
    assert [comes(s, "book fair"), comes(s, "art show")] == [False, True]


def test_a_new_symbol_under_a_known_signature_asks_and_is_never_learned(s):
    assert [comes(s, "bake sale"), comes(s, "book fair")] == [False, True]
    kept = s.ledger.get_meta(META)
    for name, under in (("art show", f"{SIGN}\n\u274c"), ("spring play", f"{SIGN}\n\U0001f6ab"), ("hat day", f"{SIGN}\n\u274c"), ("quiz", f"> \u274c\n{SIGN}")):
        assert not comes(s, name, under) and s.ledger.get_meta(META) == kept
    assert comes(s, "concert", f"{SIGN}\n\n____\n- - -\n=*=.")                                # a rule says nothing
    assert mail_gate.own("Hats on.\n-- \n\u274c")[1] and not mail_gate.own("Hats on.\n-- \n---")[1]


@pytest.mark.parametrize("line", [
    "Ms. Lane", "Mrs. D. Lane", "Dana Lane", "Dana", "Dana Lane, M.Ed.", "3rd Grade Teacher", "Grade 3 Teacher", "Assistant Principal", "Music Teacher | Band Director",
    "Room 12", "Rm. 4B - Building C", "555-0142", "Phone: (555) 555-0142 x12", "Office: 555.555.0142", "d.lane@maple.example", "Email: d.lane@maple.example",
    "www.maple.example", "https://maple.example/", "Maple School", "Maple Hill Elementary School", "MAPLE HIGH SCHOOL", "Principal, Maple Elementary", "Teacher at Maple School",
    "Kindergarten", "Grades 3-5", "Class 3B", "Coach Lane"])
def test_a_line_in_the_shape_of_a_signature_can_be_learned(line):
    assert shaped([line], FROM) is not any(x in line.casefold() for x in ("school", "elementary"))     # a school's name is not


@pytest.mark.parametrize("line", [
    "School's off", "School\u2019s off", "No rehearsal", "No Rehearsal", "Closed", "Early dismissal", "Early Dismissal", "Called off", "Called Off", "Won't be meeting",
    "Won\u2019t Be Meeting", "Rained Out", "Rehearsal Scrubbed", "School Closed", "Closed Maple School", "Half Day School", "No Maple School", "Ms. Lane Out", "Ms. Lane Absent", "Dr. Out",
    "Coach Sick", "Band Off", "Band On Hold", "Choir X", "Room TBD", "Office shut", "Room 12 \u274c", "Room 12?", "Band :(", "12th", "4-6", "8:30-3:30", "The gym still has to say yes",
    "Bring a coat", "https://maple.example/called-it", "School Nurse", "Lee Moss", ",", "|", "\u274c"])
def test_a_line_in_any_other_shape_is_not(line):
    assert not shaped([line], FROM) and not shaped(["Ms. Lane", line], FROM)


def test_a_name_alone_needs_the_name_the_email_came_from():
    assert not shaped(["Dana Lane"], "office@maple.example") and not shaped(["No Band"], '"Maple Band, No Reply" <office@maple.example>')


@pytest.mark.parametrize("line", ["School's off", "No rehearsal", "Closed", "Early dismissal", "Called off", "Won't be meeting"])
def test_a_change_no_list_knows_asks_each_time_and_teaches_nothing(s, line):
    assert [comes(s, x, f"{SIGN}\n{line}") for x in ("bake sale", "book fair", "art show")] == [False] * 3 and not s.ledger.get_meta(META)


def test_a_whole_ordinary_signature_is_learned(s):
    under = "Thank you,\nDana Lane\n3rd Grade Teacher\nRoom 12\n555-0142"
    assert [comes(s, x, under, name="Dana Lane") for x in ("bake sale", "book fair")] == [False, True]


def test_an_email_that_stays_for_another_reason_teaches_nothing(s):
    arrives(s, "Hats", f"Hat day is December 2. Tell the nurse.\n\n{SIGN}")
    assert s.ledger.get_meta("mail_last_uid") == "1" and not s.ledger.get_meta(META)
    told(s)
    assert [comes(s, "book fair"), comes(s, "art show")] == [False, True]


@pytest.mark.parametrize("line", ["nurse@maple.example", "Ms. Wrenfield"])                 # a private word, and a child's name in it
def test_a_private_word_or_a_childs_name_under_a_signature_asks_each_time(s, line):
    assert shaped([line], FROM) and [comes(s, x, f"{SIGN}\n{line}") for x in ("bake sale", "book fair")] == [False] * 2 and not s.ledger.get_meta(META)
    with s.ledger.tx() as db:                                                             # known all the same, from before the name was given
        s.ledger.set_meta(META, after(mail(-9, ["Ms. Lane", "Room 4", line])), db)
    assert not comes(s, "art show", f"{SIGN}\n{line}") and comes(s, "spring play")


def put(s, kept):
    """A memory from before, then a read with no mail in it."""
    with s.ledger.tx() as db:
        s.ledger.set_meta(META, kept, db)
    reads(s, 2)
    return s.ledger.get_meta(META)


def test_a_read_that_learns_nothing_still_saves_what_was_dropped_or_reset(s, caplog):
    arrives(s, "Hats", "Hats on.")
    both = after(mail(days=-200, who="a@maple.example"), today=TODAY - timedelta(200))
    assert json.loads(both)["senders"] and json.loads(put(s, both))["senders"] == {}
    good = after(mail())
    assert put(s, good) == good and "signatures" not in caplog.text
    fresh = put(s, "Room 4 {")
    assert json.loads(fresh)["senders"] == {} and put(s, fresh) == fresh
    [line] = [x for x in caplog.messages if "signatures" in x]                            # once: the next read finds a good one
    assert "Room" not in line


def test_a_line_was_last_seen_the_day_its_email_was_sent_and_never_after_today():
    def seen(kept):
        return [v[2] for lines in json.loads(kept)["senders"].values() for v in lines.values()]
    assert seen(after(mail(under=["Ms. Lane"], days=-30))) == ["2026-09-21"]
    assert seen(after(mail(under=["Ms. Lane"]), mail(under=["Ms. Lane"], days=-30))) == ["2026-10-21"]     # old mail read again
    assert seen(after(mail(under=["Ms. Lane"], days=1))) == ["2026-10-21"]
    assert seen(after(mail(days=2))) == seen(after(mail(days=-181))) == []                 # what the next read would not take


def test_two_emails_sent_in_one_second_do_not_clear_each_other():
    for pair in ((mail(words="A"), mail(words="B")), (mail(words="B"), mail(words="A"))):
        kept = Signatures(after(*pair), TODAY)
        assert [kept.knows(m) for m in (*pair, mail(1))] == [False, False, True]

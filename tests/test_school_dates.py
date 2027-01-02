"""0.29.4: a date in mail from the kids' school or a teacher goes on Family with no tap; anything unclear keeps its card.

The whole road runs here: raw emails over a fake IMAP, Gmail's verdict read by the real code, a fake iCloud and a fake
Google. The first model's reading is a table (ANSWERS by subject): what it would say of each made-up email. The second's
(Second) is a plain yes with the sentence that writes the day, unless a test gives another answer. So these tests show
what plain code does with their readings, right or wrong. Whether they read that way is for a live check. All names,
schools and addresses are invented. Today is Wed Oct 21, 2026, 9 AM."""
import json
import re
from datetime import date, datetime

import pytest

from harness import choices, mail_dates, mail_gate, render, school_dates
from harness.mail_dates import MailDates, Mailbox
from harness.engines import EngineError
from harness.school_dates import listed
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from fakes import SyncExecutor
from test_family_add import on, rig  # noqa: F401
from test_family_copy import GMAIL, TZ
from test_family_gmail import g  # noqa: F401
from test_mail_dates import Engine, EngineResult

OFFICE = "office@maple.example"
TEACHER = "r.lane@maple.example"


def item(what, day, time="", *, kind="event", school=True, moved=False, cancelled=False, was=""):
    return {"what": what, "date": day, "kind": kind, "time": time, "rescheduled": moved, "address": "", "school": school,
            "cancelled": cancelled, "was": was}


def raw(n, subject, text, frm=OFFICE, *, name="Maple School", proven=True, extra="", kind="plain", hello="Hello Maple School families!"):
    """One email, as Gmail gives it. It opens as a school's to all its families does, unless `hello` says otherwise: any other
    school email stays on the Pi (test_mail_gate.py)."""
    hello = hello and (f"<p>{hello}</p>" if kind == "html" else f"{hello}\n\n")
    domain = frm.rpartition("@")[2]
    verdict = "pass" if proven else "fail"
    return (f"Authentication-Results: mx.google.com; dkim={verdict} header.i=@{domain} header.s=s1 header.b=abc; "
            f"dmarc={verdict} (p=NONE sp=NONE dis=NONE) header.from={domain}\r\n"
            f"From: {name} <{frm}>\r\nSubject: {subject}\r\nDate: Tue, 20 Oct 2026 08:00:00 -0400\r\n"
            f"Message-ID: <{n}@mail.example>\r\n{extra}Content-Type: text/{kind}; charset=utf-8\r\n\r\n{hello}{text}").encode()


class Inbox:
    """Gmail over IMAP, read only: {uid: raw email}."""
    def __init__(self):
        self.mail = {}

    def login(self, *a): return "OK", [b""]
    def select(self, *a, **k): return "OK", [b"1"]
    def status(self, *a): return "OK", [b'"INBOX" (UIDVALIDITY 7)']
    def logout(self): pass

    def uid(self, command, *args):
        if command == "SEARCH":
            return "OK", [" ".join(map(str, sorted(self.mail))).encode()]
        if "BODYSTRUCTURE" in args[1]:
            return "OK", [b"(TEXT PLAIN)"]
        head = "HEADER" in args[1]
        return "OK", [(f"{u} (UID {u} BODY[] {{9}}".encode(),
                       self.mail[int(u)].split(b"\r\n\r\n")[0] + b"\r\n\r\n" if head else self.mail[int(u)][:mail_dates.MAX_BYTES])
                      for u in args[0].split(",")]


def numbered(user):
    """The sentences the second reader is asked about one by one."""
    return [(int(n), x) for n, x in re.findall(r"(?m)^(\d+)\. (.*)", user.split("</email>")[1])]


class Second:
    """The second reader: says yes, quotes the sentence that writes the day and has the most of the date's words, and gives
    a plain no to each numbered sentence without any of the words in `opens`. `says` by the date's name: other fields, or
    None for no answer."""
    def __init__(self):
        self.asked, self.says, self.sent, self.opens = [], {}, [], []

    def complete(self, *, system, user, schema):
        assert system == school_dates.SYSTEM and schema == school_dates.schema()
        what, day = re.match(r"What: (.*)\nDay: (.*)", user).groups()
        day = datetime.strptime(day, "%A, %B %d, %Y").date().isoformat()
        self.asked.append(what)
        self.sent.append(user)
        says = self.says.get(what, {})
        if says is None:
            raise EngineError("retryable", "overloaded")
        text = user.split("<email>\n")[1].split("\n</email>")[0]
        parts = [p for p in re.split(r"(?<=[.!?]) (?=[A-Z])|\n", text) if school_dates.written(p, day)]
        quote = max(parts, key=lambda p: len(set(re.findall(r"\w+", what.lower())) & set(re.findall(r"\w+", p.lower()))),
                    default="")
        rows = numbered(user)
        starts = school_dates._start(school_dates._blank(school_dates._undotted(quote))[2], what)
        return EngineResult("ok", {"happening": True, "starts": starts, "for_them": True, "kind": "date", "open": False, "quote": quote,
                                   "doubt": "", "sentences": [{"number": n, "open": any(w in x for w in self.opens)} for n, x in rows],
                                   **says}, "claude", "opus", 100, 20, 0.02)


LISTED = f"{OFFICE}, {TEACHER}, coach@rec.example"


def options(s, **kw):
    """His App options: the school's office, one teacher and a coach listed, and the children's names, unless given."""
    (s.data / "options.json").write_text(json.dumps({"school_senders": LISTED, "children": "Wren, Otis", **kw}))


@pytest.fixture
def s(g, tmp_path):
    """His mail and calendars, with the school's office and one teacher listed in school_senders."""
    g.inbox, g.engine, g.second, g.data = Inbox(), Engine(), Second(), tmp_path / "data"
    g.data.mkdir()
    g.md = MailDates(g.ledger, g.client, SyncExecutor(), address=lambda: GMAIL, password=lambda: "abcdefghijklmnop",
                     engine_fn=lambda: g.engine, writes_on=lambda: True, tz=TZ, sleep=lambda s: None,
                     mailbox=lambda a, p: Mailbox(a, p, connect=lambda: g.inbox), family=g.fa.client,
                     data_dir=str(g.data), check_fn=lambda: g.second)
    g.md.bind(1)
    g.md.to_family = lambda title, day, start: True
    g.logged, log_quiet = [], g.md.school._log_quiet          # 0.29.22: what is only logged, never said (kept)
    g.md.school._log_quiet = lambda u: (g.logged.append(u), log_quiet(u))
    options(g)
    g.icloud.events.clear()
    return g


def tick(s, **later):
    if later:
        s.clock.advance(**later)
    s.md.run(paused=False)


def get(s, subject, text, *items, frm=OFFICE, **kw):
    """One email arrives, is read, and what comes of it is acted on."""
    n = len(s.inbox.mail) + 1
    s.inbox.mail[n] = raw(n, subject, text, frm, **kw)
    s.engine.answers[subject] = list(items)
    s.clock.advance(minutes=6)
    for _ in range(4):
        tick(s, minutes=2)


def family(s):
    out = []
    for _, ics in s.icloud.events.values():
        line = {x.split(":")[0].split(";")[0]: x.split(":", 1)[1] for x in ics.split("\r\n") if ":" in x}
        out.append(f"{line['DTSTART']} {line['SUMMARY']}")
    return sorted(out)


def told(s):
    """What he's been sent since the last look, as (text, its button labels)."""
    s.c.outbox.flush()
    out = [(m[1], [label for row in m[2] or [] for label, _ in row]) for m in s.bot.sent]
    s.last, s.bot.sent[:] = list(s.bot.sent), []
    return out


def kept(s):
    """0.29.22: each email only written to the log since the last look, as (text, no buttons), in the words its message had before,
    one each. No line for any of those was sent to him."""
    s.c.outbox.flush()
    assert not [m[1] for m in s.bot.sent for u in s.logged if f"{school_dates._WHY[u['why']]}:</b> {render.escape(u['subject'])}\n" in m[1]]
    out = [(f"<b>{school_dates._WHY[u['why']]}:</b> {render.escape(u['subject'])}\nFrom: {render.escape(u['sender'])}"
            + (f"\nIt writes {', '.join(map(school_dates._day, u['days'][:10]))}." if u["days"] else "")
            + ("\n\nNone of this went on a calendar." if u["why"] not in school_dates._READ else ""), []) for u in s.logged]
    s.logged[:] = []
    return out


def told_or_kept(s):
    """What he's sent, then what is only logged (kept)."""
    logged = kept(s)
    return told(s) + logged


def tap(s, label):
    """His tap on the newest message told() showed with this button."""
    data = next(d for m in reversed(s.last) for row in m[2] or [] for lab, d in row if lab == label)
    c = s.ledger.db.execute("SELECT kind, target FROM choices WHERE nonce=?", (choices.parse(data),)).fetchone()
    said = s.md.on_choice(c["kind"], c["target"])
    tick(s, minutes=2)
    tick(s, minutes=2)
    return said


def only_a_card(s):
    """Nothing on Family, and he's asked."""
    assert family(s) == []
    [(text, buttons)] = told(s)
    assert "for the Family calendar" in text and buttons == ["Apply", "Leave it"]
    return text


CONCERT = item("Winter concert", "2026-12-10", "18:30", was="2026-12-09")       # a stray "was" changes nothing
CONCERT_TEXT = "The winter concert is Thursday, December 10 at 6:30 PM."
PUT = ["20261210T233000Z On: Winter concert"]


def test_a_school_date_goes_on_family_with_one_line_and_an_undo_that_is_remembered(s):
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert family(s) == PUT
    [(text, buttons)] = told(s)
    assert text == "<b>From school mail, now on Family:</b> Thu Dec 10 at 6:30 PM: On: Winter concert"
    assert buttons == ["Undo"] and s.google.live() == {}
    assert tap(s, "Undo").startswith("Undoing that on Family now.") and family(s) == []
    get(s, "A reminder", CONCERT_TEXT, CONCERT)                     # a later mail says it again
    assert family(s) == [] and told(s) == []


def whole(day, title):
    """An event for all of this day, as family() shows it."""
    return f"{day.replace('-', '')} {title}"


def test_one_he_took_off_by_hand_is_not_added_again(s):
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    s.icloud.events.clear()
    told(s)
    get(s, "A reminder", CONCERT_TEXT, CONCERT)
    assert family(s) == [] and told(s) == []


# -- made-up mails, as they come ----------------------------------------------------------------------------------

NEWSLETTER = ("Maple School news. Picture day: Mon, Nov 2. Book fair Nov 5. Parent conferences: November 12th, 4:00 to 7:00 "
              "p.m. Food drive 11/13. Science night Nov 17 at 6 PM. Field trip form due Nov 18. Spirit day 11/20/26. "
              "Winter concert December 10, 2026 at 6:30 PM. Report cards 12/11. Pajama day Dec 18.")
TEN = [item("Picture day", "2026-11-02"), item("Book fair", "2026-11-05"),
       item("Parent conferences", "2026-11-12", "16:00", kind="appointment"),
       item("Food drive", "2026-11-13", kind="deadline"), item("Science night", "2026-11-17", "18:00"),
       item("Field trip form", "2026-11-18", kind="deadline"), item("Spirit day", "2026-11-20"), CONCERT,
       item("Report cards", "2026-12-11"), item("Pajama day", "2026-12-18")]


def test_a_newsletters_ten_dates_go_on_in_one_message(s):
    get(s, "Maple School news", NEWSLETTER, *TEN)
    assert len(family(s)) == 10
    [(text, buttons)] = told(s)
    assert text.count("\n") == 10 and buttons == ["Undo these"] and "Thu Nov 12 at 4:00 PM" in text
    tap(s, "Undo these")
    assert family(s) == []


ROWS = [("Nov 2", "Picture day", "8:30 AM", "08:30"), ("Thu, Nov 5", "Book fair", "", ""),
        ("Nov 12", "Conferences, grades K-5", "4:00 PM - 7:00 PM", "16:00"), ("Nov 25", "Half day", "noon", "12:00"),
        ("Dec 10", "Winter concert", "6:30 PM", "18:30")]
IN_ROWS = [item(what.split(",")[0], day, at) for (_, what, _, at), day in zip(
    ROWS, ("2026-11-02", "2026-11-05", "2026-11-12", "2026-11-25", "2026-12-10"))]
BULLETS = """Dear families,

Please mark your calendars:

  * Mon, Nov 2: Picture day at 9:15 a.m.
  * Tues., Nov. 17 - Science night, 6 p.m. in the gym
  * Food drive on Friday, November 13th
  * 11/20: Spirit day (wear green!)

Thank you!"""
IN_BULLETS = [item("Picture day", "2026-11-02", "09:15"), item("Science night", "2026-11-17", "18:00"),
              item("Food drive", "2026-11-13"), item("Spirit day", "2026-11-20")]
PARAGRAPH = """Hello families! It has been a busy fall. Our field trip to the farm is on Monday,
November 9 at 9:00 AM, so please pack a lunch. The winter concert will be on Thursday,
December 10 at 6:30 PM in the gym. We can't wait to see you there!"""
IN_PARAGRAPH = [item("Farm field trip", "2026-11-09", "09:00"), CONCERT]


@pytest.mark.parametrize("text, items, kind", [
    ("Upcoming dates\n" + "\n".join(" | ".join(r[:3]) for r in ROWS), IN_ROWS, "plain"),
    ("<table>\n" + "\n".join(f"<tr><td>{a}</td>\n<td><b>{b}</b></td>\n<td>{c}</td></tr>" for a, b, c, _ in ROWS) + "</table>",
     IN_ROWS, "html"),
    (BULLETS, IN_BULLETS, "plain"),
    ("<p>Mark your calendars:</p><ul>" + "".join(f"<li>{x[4:]}</li>" for x in BULLETS.splitlines() if "*" in x) + "</ul>",
     IN_BULLETS, "html"),
    (PARAGRAPH, IN_PARAGRAPH, "plain"), (f"<div>{PARAGRAPH}</div>", IN_PARAGRAPH, "html"), (NEWSLETTER, TEN, "plain"),
])
def test_every_date_of_a_list_or_running_text_goes_on(s, text, items, kind):
    get(s, "Maple School news", text, *items, kind=kind)
    assert len(family(s)) == len(items) and [b for _, b in told(s)] == [["Undo these"]]


@pytest.mark.parametrize("text, kind, asks", [
    ("Book fair\nDec 7\nto Dec 11", "plain", True), ("<p>Book fair Dec 7</p><p>in the library</p>", "html", False)])
def test_a_range_of_days_asks_when_the_second_reader_calls_it_open(s, text, kind, asks):
    s.second.says["Book fair"] = {"open": asks}
    get(s, "School book fair", text, item("Book fair", "2026-12-07"), kind=kind)
    if asks:
        only_a_card(s)
    assert len(family(s)) == (not asks)


@pytest.mark.parametrize("name, subject, text, items, frm, kw, lands", [
    ("a homework note", "Volcano models", "Volcano models are due Friday, Oct 30.",
     [item("Volcano model", "2026-10-30", kind="deadline")], TEACHER, {}, ["20261030 Due: Volcano model"]),
    ("a sports club", "Team schedule", "First practice is Nov 4 at 5 PM.",
     [item("First practice", "2026-11-04", "17:00", school=False)], "coach@rec.example", {}, None),
    ("a fundraiser", "School fundraiser", "Cookie dough orders are due Nov 6.",
     [item("Cookie dough orders", "2026-11-06", kind="deadline", school=False)], "sales@dough.example", {}, None),
    ("a bus notice", "School bus notice", "Bus 12 runs 10 minutes late every day next week.", [], OFFICE, {}, []),
    ("a reply chain", "RE: Field trip", "See you Nov 9! On Tue, Oct 20, Maple School wrote: The trip is Nov 9.",
     [item("Field trip", "2026-11-09")], TEACHER, {}, None),
    ("a reply by its header", "Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09")], TEACHER,
     {"extra": "In-Reply-To: <a@b.example>\r\n"}, None),
    ("a forward by its subject alone", "Fwd: Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09")], OFFICE, {},
     None),
    ("a form", "Field trip form", "The trip form is due Friday, Oct 30.",
     [item("Trip form", "2026-10-30", kind="deadline")], TEACHER, {}, [whole("2026-10-30", "Due: Trip form")]),
    ("a forward in the text", "Field trip", "FYI\n\n---------- Forwarded message ---------\nFrom: A Parent\n\nThe trip is Nov 9.",
     [item("Field trip", "2026-11-09")], TEACHER, {}, None),
    ("a list others post to", "Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09")], TEACHER,
     {"extra": "List-Post: <mailto:all@maple.example>\r\n"}, None),
    ("a look-alike sender", "Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09")],
     "office@maple-school.example", {}, None),
    ("a known address Gmail can't prove", "Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09")], OFFICE,
     {"proven": False}, None),
    ("a phone number in the title", "Field trip", "The trip is Nov 9.", [item("Trip, call 555 010 0199", "2026-11-09")],
     OFFICE, {}, None),
    ("a link in the title", "Field trip", "The trip is Nov 9.", [item("Pay at evil.example/x", "2026-11-09")],
     OFFICE, {}, []),
    ("a no-school day", "School closed", "No school Monday, Nov 9.", [item("No school", "2026-11-09")], OFFICE, {}, []),
    ("a day gone by", "Field trip", "The trip was Oct 9.", [item("Field trip", "2026-10-09")], OFFICE, {}, []),
    ("a day the email never writes", "Field trip", "The trip is a week from Monday. Hat day is Nov 20.",
     [item("Field trip", "2026-11-02")], OFFICE, {}, None),
    ("a time the email never writes", "Field trip", "The trip is Nov 9, after lunch.",
     [item("Field trip", "2026-11-09", "13:00")], OFFICE, {}, [whole("2026-11-09", "On: Field trip")]),
])
def test_made_up_mails(s, name, subject, text, items, frm, kw, lands):
    """`lands`: what goes on Family by itself; None: a card, as before."""
    get(s, subject, text, *items, frm=frm, **kw)
    if lands is None:
        only_a_card(s)
        return
    assert family(s) == lands
    only_a_line = [[]] if "next week" in text else []       # about a week, with no day: he's told, with no button
    assert [b for _, b in told_or_kept(s)] == ([["Undo"]] if lands else only_a_line)


N = "2026-11-09"                                            # a Monday


# -- the first email from a sender, and too many at once ------------------------------------------------------------

def test_a_rain_date_leaves_it_open_so_it_asks(s):
    s.second.says["Field trip"] = {"open": True, "doubt": "with a rain date of Nov 16"}
    get(s, "Field trip", "The field trip is Nov 9, with a rain date of Nov 16.", item("Field trip", N))
    assert "Mon Nov 9: On: Field trip" in only_a_card(s)


def test_a_new_senders_apply_adds_that_email_and_trusts_no_one(s):
    """Round 2, point 2: only school_senders trusts; an Apply on an unlisted address's card never does."""
    new = "m.reed@oak.example"
    get(s, "Oak School news", "Art show Nov 9. Play Nov 10.", item("Art show", "2026-11-09"), item("Play", "2026-11-10"),
        frm=new)
    text = only_a_card(s)
    assert "Art show" in text and "Play" in text and f"Sent from: {new}" in text and "isn't in school_senders" in text
    assert "once its address is in the list; any other sender asks every time" in text and "straight on" not in text
    assert tap(s, "Apply") == "Putting that on Family now."
    assert family(s) == ["20261109 On: Art show", "20261110 On: Play"]
    assert not [k for k, in s.ledger.db.execute("SELECT key FROM meta WHERE key LIKE 'mail_school_sender:%'")]
    told(s)
    get(s, "Dress rehearsal", "Rehearsal is Nov 6.", item("Rehearsal", "2026-11-06"), frm=new)
    assert len(family(s)) == 2 and [b for _, b in told(s)] == [["Apply", "Leave it"]]


@pytest.mark.parametrize("option, frm, on", [
    ("maple2.example", "j.new@maple2.example", True), ("x@y.example, @MAPLE2.example", "j.new@maple2.example", True),
    ("office@gmail.com", "office@gmail.com", True), ("gmail.com", "office@gmail.com", False),
    ("parentsquare.com", "a@mail.parentsquare.com", False), ("mail.parentsquare.com", "a@mail.parentsquare.com", False),
    ("yahoo.co.uk", "a@yahoo.co.uk", False), ("maple2.example", "a@mail.maple2.example", False),
    ("maple2.example", "a@xmaple2.example", False), ("maple2.example", "a@maple2.example.net", False), ("", OFFICE, False)])
def test_only_an_exact_address_or_a_schools_own_exact_domain_counts_as_listed(option, frm, on):
    assert listed(option, frm)[0] is on


def test_a_listed_school_needs_no_first_tap_and_undo_takes_the_date_off_only(s, caplog):
    new, other = "j.new@pine.example", "k.also@pine.example"
    options(s, school_senders="pine.example, gmail.com")
    get(s, "Pine School art", "Art show Nov 9.", item("Art show", N), frm=new)
    assert family(s) == ["20261109 On: Art show"]
    assert "1 not used" in caplog.text and "pine" not in caplog.text and "gmail" not in caplog.text
    told(s)
    assert tap(s, "Undo") == "Undoing that on Family now." and family(s) == []
    get(s, "Pine School play", "Play Nov 10.", item("Play", "2026-11-10"), frm=new)     # still listed: still on
    get(s, "Pine School hats", "Hat day Nov 12.", item("Hat day", "2026-11-12"), frm=other)
    assert family(s) == ["20261110 On: Play", "20261112 On: Hat day"]
    told(s)
    get(s, "Pine School game", "Game Nov 13.", item("Game", "2026-11-13", school=False), frm=other)
    get(s, "Pine School walk", "Walk Nov 14.", item("Walk", "2026-11-14"), frm=other, proven=False)
    assert family(s) == ["20261110 On: Play", "20261112 On: Hat day"] and len(told(s)) == 2


def undo_of(s, what):
    row = s.ledger.db.execute("SELECT batch FROM mail_dates WHERE what=?", (what,)).fetchone()
    said = s.md.on_choice("mail_dates_undo", row["batch"])
    tick(s, minutes=2)
    return said


def test_one_by_that_name_at_another_time_asks_and_apply_puts_it_on(s):
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    get(s, "Second show", "A second winter concert is Thursday, December 10 at 8:00 PM.",
        item("Winter concert", "2026-12-10", "20:00"))
    text, buttons = told(s)[-1]
    assert "at another time" in text and "school_senders" not in text and buttons == ["Apply", "Leave it"]
    undo_of(s, "Winter concert")
    tap(s, "Apply")
    assert family(s) == ["20261211T010000Z On: Winter concert"]


def test_a_tap_on_another_family_card_lets_no_one_through(s):
    who = "coach2@rec.example"
    s.ledger.db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, batch, created_at, sender,"
                        " place, cal) VALUES('k1','<old@x>','Soccer game','2026-10-25','event','family','e','b',"
                        "'2026-10-01T00:00:00+00:00',?,'','family')", (who,))
    s.ledger.db.commit()
    get(s, "Team party", "Team party at school is Nov 9.", item("Team party", N), frm=who)
    only_a_card(s)


def test_a_strangers_mail_with_the_same_message_id_stands_on_its_own_sender(s):
    s.inbox.mail[1] = raw(77, "Winter concert", CONCERT_TEXT)
    s.inbox.mail[2] = raw(77, "School gala", "Gala is Dec 20.", "x@evil.example")
    s.engine.answers.update({"Winter concert": [CONCERT], "School gala": [item("Gala", "2026-12-20")]})
    for _ in range(5):
        tick(s, minutes=3)
    assert family(s) == PUT
    cards = [t for t, b in told(s) if b == ["Apply", "Leave it"]]
    assert len(cards) == 1 and "Gala" in cards[0] and "Sent from: x@evil.example" in cards[0]


@pytest.mark.parametrize("second", ["4:20", "4:10"])
def test_two_children_at_one_event_both_get_on(s, second):
    at = f"16:{second[-2:]}"
    get(s, "Conferences", f"The Grade 2 conference is Nov 12 at 4:00 PM. The Grade 3 conference is Nov 12 at {second} PM.",
        item("Grade 2 conference", "2026-11-12", "16:00", kind="appointment"),
        item("Grade 3 conference", "2026-11-12", at, kind="appointment"))
    assert len(family(s)) == 2 and "4:00 PM" in (text := told(s)[0][0]) and f"{second} PM" in text


def test_two_times_by_one_name_on_one_day_ask_for_both(s):
    """Nothing says which child each is for, or that the second isn't the first one's new time."""
    get(s, "Conferences", "One parent conference is Nov 12 at 4:00 PM. The other parent conference is Nov 12 at 4:20 PM.",
        item("Parent conference", "2026-11-12", "16:00"), item("Parent conference", "2026-11-12", "16:20"))
    said = str(told(s))
    assert family(s) == [] and "4:00 PM" in said and "4:20 PM" in said


@pytest.mark.parametrize("second", ["4:00", "4:10", "4:20"])
def test_a_second_childs_event_from_another_teacher_is_asked_about_and_goes_on(s, second):
    get(s, "Conference", "Your Grade 2 conference is Nov 12 at 4:00 PM.", item("Grade 2 conference", "2026-11-12", "16:00"))
    told(s)
    get(s, "School conference", f"Your Grade 3 conference is Nov 12 at {second} PM.",
        item("Grade 3 conference", "2026-11-12", f"16:{second[-2:]}"), frm=TEACHER)
    [(text, buttons)] = told(s)
    assert buttons == ["Apply", "Leave it"] and "Grade 3" in text and len(family(s)) == 1


def test_an_unproven_senders_dates_are_placed_as_before_0_29_4(s):
    """Round 1, point 10: Family only for a date that may go on with no tap; else whose(), as in 0.29.3, so two dates by
    one name from one unproven email are one card, as any such mail is."""
    get(s, "Conferences", "Nov 12 at 4:00 PM. Nov 12 at 4:20 PM.", item("Parent conference", "2026-11-12", "16:00"),
        item("Parent conference", "2026-11-12", "16:20"), proven=False)
    assert {r["cal"] for r in s.ledger.db.execute("SELECT cal FROM mail_dates")} == {mail_dates.whose(
        f"Maple School <{OFFICE}>", "Conferences", "Parent conference")} == {"unclear"}
    [(text, _)] = told(s)
    assert "doesn't say whose it is" in text


def test_leave_it_puts_nothing_on_and_lets_no_one_through(s):
    get(s, "Oak School news", "Art show Nov 9.", item("Art show", "2026-11-09"), frm="m.reed@oak.example")
    only_a_card(s)
    assert tap(s, "Leave it") == "Left it off Family." and family(s) == []
    get(s, "Oak School play", "Play Nov 10.", item("Play", "2026-11-10"), frm="m.reed@oak.example")
    only_a_card(s)


def test_an_email_or_a_day_with_too_many_is_one_card(s):
    get(s, "Maple School news", NEWSLETTER + " Hat day Jan 5. Sock day Jan 6.", *TEN,
        item("Hat day", "2027-01-05"), item("Sock day", "2027-01-06"))
    assert family(s) == [] and any("more than I add without asking" in t for t, _ in told(s))
    tap(s, "Leave it")
    many = [(f"{w} day", f"2027-01-{n:02d}") for n, w in enumerate(
        "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand Frost Moss Fern Clay Rose Mint Sky".split(), 11)]
    for part in (many[:9], many[9:15]):
        get(s, f"School {part[0][0]}", " ".join(f"{w} Jan {d[-2:]}." for w, d in part), *(item(w, d) for w, d in part))
        told(s)
    assert len(family(s)) == 15
    get(s, "School Mint", "Mint day Jan 27.", item("Mint day", "2027-01-27"))
    assert len(family(s)) == 15 and "more than I add" in told(s)[0][0]


# -- already there --------------------------------------------------------------------------------------------------

def seed(s, title, start="DTSTART;VALUE=DATE:20261109", end="DTEND;VALUE=DATE:20261110"):
    s.icloud.seed(FAMILY_PATH + "hers.ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", "BEGIN:VEVENT", "UID:hers", "DTSTAMP:20261001T120000Z", start, end,
        f"SUMMARY:{title}", "END:VEVENT", "END:VCALENDAR", ""]))


@pytest.mark.parametrize("title, at, asks", [("Field trip", "", False), ("Zoo field trip!", "", True),
                                             ("Farm visit", "T140000Z", True), ("Piano", "", False)])
def test_a_date_already_on_family_is_not_added_and_one_that_might_be_asks(s, title, at, asks):
    seed(s, title, *([f"DTSTART:20261109{at}", "DTEND:20261109T150000Z"] if at else []))
    get(s, "Field trip", "The field trip is Nov 9 at 9 AM.", item("Field trip", "2026-11-09", "09:00"))
    assert len(family(s)) == (2 if title == "Piano" else 1)
    assert [b for _, b in told(s)] == ([["Apply", "Leave it"]] if asks else [["Undo"]] if title == "Piano" else [])


# -- a later email never acts alone, and is never passed over -----------------------------------------------------------

def with_concert(s):
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    told(s)


def concert(day="2026-12-10", time="", **kw):
    return item("Winter concert", day, time, **kw)


@pytest.mark.parametrize("text, it, says", [
    ("The winter concert has moved to December 15.", concert("2026-12-15", moved=True), "Tue Dec 15: On: Winter concert\n"),
    ("The winter concert has moved from Dec 10 to Dec 15 at 6:30 PM.",
     concert("2026-12-15", "18:30", moved=True, was="2026-12-10"),
     "Tue Dec 15 at 6:30 PM: On: Winter concert (it was Thu Dec 10)\n"),
    ("The Dec 10 winter concert is now Dec 15.", concert("2026-12-15", moved=True, was="2026-12-10"),
     "Tue Dec 15: On: Winter concert (it was Thu Dec 10)\n"),
    ("The winter concert has moved from Dec 10 to Dec 15.", concert("2026-12-15", moved=True, was="2026-12-09"),
     "Tue Dec 15: On: Winter concert\n"),                              # a day the email never writes isn't shown
    ("The winter concert has moved from Dec 10 to Dec 15.", concert("2026-12-15", moved=True, was="soon"),
     "Tue Dec 15: On: Winter concert\n"),
    ("The winter concert has moved from Thurs., Dec. 10 to Dec. 15.", concert("2026-12-15", moved=True, was="2026-12-10"),
     "Tue Dec 15: On: Winter concert (it was Thu Dec 10)\n"),
    ("The winter concert is put off a week. Hat day is Nov 20.", concert("2026-12-17", moved=True), "Thu Dec 17: On: Winter concert\n"),
    ("The rehearsal is now December 14.", item("Winter concert rehearsal", "2026-12-14", moved=True), "Mon Dec 14: "),
    ("The winter concert on December 10 is cancelled.", concert(cancelled=True), "Thu Dec 10: On: Winter concert\n"),
    ("The winter concert on December 10 at 7:30 PM is cancelled.", concert(time="19:30", cancelled=True), "at 7:30 PM: On: W"),
    ("The winter concert is cancelled. Hat day is Nov 20.", concert(cancelled=True), "Thu Dec 10: On: Winter concert\n"),
    ("The winter concert rehearsal on December 10 is cancelled. The concert is still on.",
     item("Winter concert rehearsal", "2026-12-10", cancelled=True), "Winter concert rehearsal\n")])
@pytest.mark.parametrize("kw", [{}, {"frm": TEACHER}, {"frm": "x@other.example"}, {"proven": False}])
def test_a_move_or_cancellation_changes_nothing_and_says_what_it_is(s, text, it, says, kw):
    with_concert(s)
    get(s, "Winter concert news", text, it, **kw)
    assert family(s) == PUT
    [(said, buttons)] = told(s)
    assert says in said and "I haven't changed Family" in said and f"it's from: {kw.get('frm', OFFICE)}" in said
    assert ("so it isn't proven" in said) is ("proven" in kw)                  # round 1, point 10
    assert buttons == (["Apply", "Leave it"] if it["rescheduled"] else [])


def test_apply_puts_a_moves_new_day_on_and_leaves_the_old_one(s):
    with_concert(s)
    get(s, "Winter concert news", "The winter concert has moved to December 15.", concert("2026-12-15", moved=True))
    assert "If the old one is there, it stays until you take it off" in told(s)[0][0]
    tap(s, "Apply")
    assert family(s) == [*PUT, "20261215 On: Winter concert"]
    assert told(s)[0][1] == ["Undo"]
    tap(s, "Undo")
    assert family(s) == PUT


def test_leave_it_on_a_move_changes_nothing_and_neither_tap_gives_trust(s):
    new = "m.reed@oak.example"
    for n, label in enumerate(("Leave it", "Apply")):
        get(s, f"Oak School play {n}", f"The play has moved to Nov 1{n}.", item("Play", f"2026-11-1{n}", moved=True), frm=new)
        told(s)
        tap(s, label)
    assert family(s) == ["20261111 On: Play"]
    told(s)
    get(s, "Oak School hats", "Hat day Nov 12.", item("Hat day", "2026-11-12"), frm=new)
    assert len(family(s)) == 1 and [b for _, b in told(s)] == [["Apply", "Leave it"]]


def test_spirit_days_a_wrong_old_day_moves_nothing(s):
    for n in ("06", "13"):
        get(s, f"Spirit day {n}", f"A spirit day is Nov {n}.", item("Spirit day", f"2026-11-{n}"))
    told(s)
    get(s, "Spirit day change", "Spirit day has moved from Nov 6 to Nov 20.",
        item("Spirit day", "2026-11-20", moved=True, was="2026-11-13"))
    assert family(s) == ["20261106 On: Spirit day", "20261113 On: Spirit day"]
    [(text, _)] = told(s)
    assert "Fri Nov 20: On: Spirit day\n" in text


def test_two_childrens_cancelled_conference_is_said_and_both_stay(s):
    get(s, "Conferences", "The Grade 2 conference is Nov 12 at 4:00 PM. The Grade 3 conference is Nov 12 at 4:20 PM.",
        item("Grade 2 conference", "2026-11-12", "16:00"), item("Grade 3 conference", "2026-11-12", "16:20"))
    told(s)
    get(s, "Conference off", "The Grade 3 conference on Nov 12 at 4:20 PM is cancelled.",
        item("Grade 3 conference", "2026-11-12", "16:20", cancelled=True))
    assert len(family(s)) == 2 and "calls this off" in told(s)[0][0]


def get_apart(s, subject, text, *found):
    """`get`, with a sentence after its first: a "moved" right beside the play's day would make the play a card."""
    get(s, subject, text.replace("Nov 9. ", "Nov 9. Hats on. ", 1), *found)


def test_changes_in_one_email_are_one_message_for_each_kind_beside_its_new_dates(s, get=get_apart):
    with_concert(s)
    get(s, "Maple School changes", "The play is Nov 9. The gala has moved to Nov 16 and hat day has moved to Nov 17. "
        "The winter concert on Dec 10 is cancelled.", item("Play", "2026-11-09"), item("Gala", "2026-11-16", moved=True),
        item("Hat day", "2026-11-17", moved=True), concert(cancelled=True))
    assert family(s) == PUT                                          # the play asks, as something in the email is off
    said = told(s)
    assert len(said) == 3 and sum("Gala" in t and "Hat day" in t for t, _ in said) == 1
    assert sum("calls this off" in t for t, _ in said) == 1


def test_a_change_late_in_a_long_email_is_still_said(s):
    odd = [item(f"{w} day", "2026-11-09") for w in "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand".split()]
    get(s, "School news", "The winter concert on Dec 10 is cancelled.", *odd, concert(cancelled=True))
    assert sum("calls this off" in t for t, _ in told(s)) == 1


def test_a_change_waits_out_the_night_unless_its_about_the_next_day(s):
    s.clock.advance(hours=13, minutes=30)                           # 10:30 PM
    get(s, "Concert off", "The winter concert on Dec 10 is cancelled.", concert(cancelled=True))
    get(s, "Play moved", "The play has moved to Nov 9.", item("Play", "2026-11-09", moved=True))
    assert told(s) == []
    get(s, "Hat day off", "Hat day on Oct 22 is cancelled.", item("Hat day", "2026-10-22", cancelled=True))
    assert "Hat day" in told(s)[0][0]
    tick(s, hours=9)
    assert len(told(s)) == 2


def test_a_school_day_off_or_a_coachs_change_is_not_a_change_here(s):
    get(s, "Team practice", "Practice on Nov 9 is cancelled.", item("Practice", N, school=False, cancelled=True),
        frm="coach@rec.example")
    [(text, buttons)] = told(s)
    assert family(s) == [] and "called off or moved" in text and buttons == []          # only the line that says so


def test_undo_leaves_an_event_someone_edited(s):
    with_concert(s)
    get(s, "Hat day", "Hat day is Nov 9.", item("Hat day", N))
    path = next(p for p, e in s.icloud.events.items() if "Hat day" in e[1])
    s.icloud.human_edit(path, "END:VEVENT", "DESCRIPTION:Bring flowers\r\nEND:VEVENT")
    told(s)
    tap(s, "Undo")
    assert family(s) == ["20261109 On: Hat day", *PUT] and told(s)[0][0].startswith("<b>Left as it is on Family")


# -- told only what's true, and when ----------------------------------------------------------------------------------

def test_he_is_told_only_once_a_read_finds_it(s):
    real, s.icloud.request = s.icloud.request, lambda method, *a, **k: real(
        "NOPE" if method in ("GET", "PUT") else method, *a, **k)
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    tick(s, hours=3)
    assert family(s) == [] and told(s) == []
    s.icloud.request = real
    tick(s, minutes=2)
    assert family(s) == PUT and told(s)[0][0].startswith("<b>From school mail, now on Family")


def test_a_write_never_confirmed_is_not_told_as_there(s):
    real = s.icloud.request
    s.icloud.request = lambda method, *a, **k: real("NOPE" if method in ("GET", "PUT") else method, *a, **k)
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    tick(s, hours=25)
    [(text, _)] = told(s)
    assert "Not confirmed" in text and "now on Family" not in text


def test_something_else_found_at_its_address_is_not_told_as_there(s):
    real = s.md.family.fetch

    def fetch(href):
        out, body = real(href)
        return out, body.replace("UID:hm-", "UID:other-")
    s.md.family.fetch = fetch
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert told(s) == []


def test_a_lost_answer_never_makes_a_second_event(s):
    s.icloud.drop_response_next = True
    with_concert(s)
    assert family(s) == PUT


def test_his_line_waits_out_the_night_unless_its_about_the_next_day(s):
    s.clock.advance(hours=13, minutes=30)                           # 10:30 PM
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert family(s) == PUT and told(s) == []
    get(s, "Hat day", "Hat day is tomorrow, Oct 22.", item("Hat day", "2026-10-22"))
    assert "Hat day" in told(s)[0][0]
    tick(s, hours=9)
    assert "Winter concert" in told(s)[0][0]


def test_while_stopped_nothing_goes_on_and_his_undo_still_works(s):
    with_concert(s)
    s.inbox.mail[2] = raw(2, "Hat day", "Hat day is Nov 9.")
    s.engine.answers["Hat day"] = [item("Hat day", "2026-11-09")]
    tick(s, minutes=6)                                              # read, not yet acted on
    c = s.ledger.db.execute("SELECT target FROM choices WHERE kind='mail_dates_undo'").fetchone()
    s.md.on_choice("mail_dates_undo", c["target"])
    s.md.run(paused=True)
    assert family(s) == []


def test_calendars_that_cant_be_read_wait_then_ask(s):
    s.icloud.down = True
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert told(s) == []
    s.icloud.down = False
    tick(s, minutes=2)
    assert family(s) == PUT


def test_the_models_reading_is_asked_for_and_only_a_plain_yes_counts():
    props = mail_dates.output_schema()["properties"]["output"]["properties"]["items"]["items"]
    assert set(props["required"]) == set(props["properties"]) >= {"school", "cancelled", "was"}
    assert "judged from the whole email" in mail_dates.SYSTEM
    m = mail_dates.Message(1, "<1@x>", f"School <{OFFICE}>", "Trip", None, proven=OFFICE, own="The trip is Nov 9.")
    for answer, direct in ((True, True), ("true", False), (None, False)):
        [f] = mail_dates.parse_items({"items": [{**item("Trip", N), "school": answer}]}, date(2026, 10, 21), m)
        assert f.direct is direct


@pytest.mark.parametrize("off", ["option", "family"])
def test_turned_off_every_date_asks_as_before(s, off):
    if off == "option":
        options(s, school_dates=False)
    else:
        s.md.family_on = lambda: False
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert family(s) == []
    assert told(s)[0][1] == (["Apply", "Leave it"] if off == "option" else ["Leave it"])


# -- review round 1 ---------------------------------------------------------------------------------------------------

def row_of(s, what):
    return dict(s.ledger.db.execute("SELECT * FROM mail_dates WHERE what=?", (what,)).fetchone())


def failing(s, *methods, after=None):
    """These requests to iCloud fail (after a PUT, with `after`) until the returned function puts them back."""
    real, wrote = s.icloud.request, []

    def request(method, *a, **k):
        if after and method == "PUT" and not wrote:
            wrote.append(1)
            s.icloud.drop_response_next = True
            return real(method, *a, **k)
        fail = method in methods and (not after or wrote)
        return real("NOPE" if fail else method, *a, **k)
    s.icloud.request = request
    return lambda: setattr(s.icloud, "request", real)


@pytest.mark.parametrize("frm", ["maple.office@gmail.com", "news@parentsquare.com", "office@tuta.com"])
def test_1_apply_on_a_shared_mail_service_adds_that_email_and_trusts_no_one(s, frm):
    get(s, "Maple School news", "Art show Nov 9.", item("Art show", N), frm=frm)
    text = only_a_card(s)
    assert "isn't in school_senders" in text and "straight on" not in text
    tap(s, "Apply")
    assert family(s) == ["20261109 On: Art show"]
    told(s)
    get(s, "Maple School play", "Play Nov 10.", item("Play", "2026-11-10"), frm=frm)
    assert len(family(s)) == 1 and [b for _, b in told(s)] == [["Apply", "Leave it"]]


def test_1_a_shared_domain_in_school_senders_is_refused_once_and_its_exact_address_still_works(s, caplog):
    for option, frm, on in (("tuta.com", "a@tuta.com", False), ("mailbox.org", "a@mailbox.org", False),
                            ("a@tuta.com", "a@tuta.com", True), ("a@mailbox.org", "a@mailbox.org", True)):
        assert listed(option, frm)[0] is on
    (s.data / "options.json").write_text(json.dumps({"school_senders": "mailbox.org, a@tuta.com"}))
    assert not s.md.school._trusted("b@mailbox.org") and s.md.school._trusted("a@tuta.com")
    s.md.school._trusted("c@mailbox.org")
    [line] = [r.getMessage() for r in caplog.records if "school_senders" in r.getMessage()]
    assert line.startswith("school_senders: 1 not used (a domain many senders share") and "mailbox" not in line


@pytest.mark.parametrize("off", ["option", "unlisted"])
def test_4_an_automatic_write_rechecks_the_option_and_the_senders_trust(s, off):
    back = failing(s, "PUT")
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert row_of(s, "Winter concert")["state"] == "fam_add" and told(s) == []
    if off == "option":
        options(s, school_dates=False)
    else:
        options(s, school_senders=TEACHER)
    back()
    tick(s, minutes=2)
    tick(s, minutes=2)
    assert family(s) == []
    assert "Winter concert" in only_a_card(s) and not s.ledger.get_meta(school_dates.TAPPED + row_of(s, "Winter concert")["key"])


def test_4_one_his_tap_approved_still_goes_on_with_the_option_off(s):
    get(s, "Oak School news", "Art show Nov 9.", item("Art show", N), frm="m.reed@oak.example")
    told(s)
    back = failing(s, "PUT")
    tap(s, "Apply")
    options(s, school_dates=False)
    back()
    tick(s, minutes=2)
    assert family(s) == ["20261109 On: Art show"] and s.ledger.get_meta(school_dates.TAPPED + row_of(s, "Art show")["key"])


@pytest.mark.parametrize("landed", [True, False])
def test_5_a_day_that_passes_during_retries_is_told_in_the_morning_and_never_written_late(s, landed):
    back = failing(s, "GET", "PUT", after=landed) if landed else failing(s, "GET", "PUT")
    get(s, "Hat day", "Hat day is Wednesday, Oct 21.", item("Hat day", "2026-10-21"))
    assert row_of(s, "Hat day")["state"] == "fam_add" and told(s) == []
    s.clock.advance(hours=16)                                       # 1 AM, the next day
    back()
    tick(s, minutes=2)
    assert told(s) == [] and row_of(s, "Hat day")["state"] == ("fam_live" if landed else "fam_done")
    tick(s, hours=6)
    [(text, buttons)] = told(s)
    if landed:
        assert text.startswith("<b>From school mail, now on Family") and buttons == ["Undo"]
    else:
        assert text.startswith("<b>Its day went by and I never saw it on Family") and buttons == [] and family(s) == []


def test_6_a_conflict_that_turns_up_before_the_write_makes_a_card_and_his_apply_stands(s):
    back = failing(s, "PUT")
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    seed(s, "Winter concert", "DTSTART:20261211T010000Z", "DTEND:20261211T020000Z")
    back()
    tick(s, minutes=2)
    tick(s, minutes=2)
    assert family(s) == ["20261211T010000Z Winter concert"]
    [(text, _)] = told(s)
    assert "at another time" in text
    tap(s, "Apply")
    assert family(s) == ["20261210T233000Z On: Winter concert", "20261211T010000Z Winter concert"]


def test_7_an_undo_that_fails_says_so_and_can_be_tried_again(s):
    with_concert(s)
    back = failing(s, "DELETE")
    tap(s, "Undo")
    tick(s, hours=25)
    [(text, buttons)] = told(s)
    assert text.startswith("<b>Couldn't take this off Family; it may still be there:</b>") and buttons == ["Undo"]
    assert "Not confirmed" not in text and family(s) == PUT
    back()
    tap(s, "Undo")
    assert family(s) == []


@pytest.mark.parametrize("lines", [4000, 300])
def test_8_a_message_cut_short_asks(s, lines):
    """Longer than is fetched, or than is sent: what isn't read may take the date back. So the second reader isn't asked."""
    sent, answer = [], s.engine.complete
    s.engine.complete = lambda **k: (sent.append(k["user"]), answer(**k))[1]
    get(s, "Winter concert", CONCERT_TEXT + "\n" + "Books are on sale.\n" * lines, CONCERT)
    only_a_card(s)
    assert len(sent[0]) < mail_dates.MAX_TEXT + 1000 and s.second.sent == []


def test_9_mail_read_again_under_the_new_key_reuses_its_0_29_3_row(s):
    import hashlib
    old = hashlib.sha256(b"<1@mail.example>|2026-12-10|winter concert").hexdigest()[:32]
    s.ledger.db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, batch, created_at, sender,"
                        " place, cal) VALUES(?,'<1@mail.example>','Winter Concert','2026-12-10','event','ask','e',NULL,"
                        "'2026-10-20T12:00:00+00:00',?,'','family')", (old, OFFICE))
    s.ledger.db.commit()
    s.md._seen = frozenset                     # read again, as a rebuilt read would, though its id is known
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert "Winter concert" in s.engine.asked and family(s) == [] and told(s) == []
    assert [r["key"] for r in s.ledger.db.execute("SELECT key FROM mail_dates")] == [old]


@pytest.mark.parametrize("extra", [
    "Sender: Maple Families <maple-families@googlegroups.com>\r\nList-Id: <maple-families.googlegroups.com>\r\n",
    "List-Id: Maple news <news.maple.example>\r\n", "Sender: someone@maple.example\r\n"])
def test_11_a_group_or_list_message_is_passed_on(s, extra):
    get(s, "Field trip", "The field trip is Nov 9.", item("Field trip", N), extra=extra)
    only_a_card(s)


def test_11_a_sender_header_naming_the_sender_itself_is_no_pass_on(s):
    get(s, "Field trip", "The field trip is Nov 9.", item("Field trip", N), extra=f"Sender: {OFFICE}\r\n")
    assert family(s) == ["20261109 On: Field trip"]


def test_12_the_days_cap_counts_from_his_own_midnight(s):
    s.clock.advance(hours=13)                                       # 10 PM his time, 2 AM the next day in UTC
    many = [(f"{w} day", f"2027-01-{n:02d}") for n, w in enumerate(
        "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand Frost Moss Fern Clay".split(), 11)]
    for part in (many[:9], many[9:]):
        get(s, f"School {part[0][0]}", " ".join(f"{w} Jan {d[-2:]}." for w, d in part), *(item(w, d) for w, d in part))
    assert len(family(s)) == 15
    s.clock.advance(hours=11)                                       # 9 AM his time: a new day
    get(s, "School Mint", "Mint day Jan 27.", item("Mint day", "2027-01-27"))
    assert len(family(s)) == 16


# -- review round 2 ---------------------------------------------------------------------------------------------------

def test_r2_1_the_same_event_turning_up_before_the_write_is_there_and_never_doubled(s):
    back = failing(s, "PUT")
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    assert row_of(s, "Winter concert")["state"] == "fam_add"
    seed(s, "On: Winter concert", "DTSTART:20261210T233000Z", "DTEND:20261211T003000Z")      # its title and slot
    back()
    tick(s, minutes=2)
    tick(s, minutes=2)
    assert family(s) == PUT and len(s.icloud.events) == 1                                    # hers, and no second PUT
    assert row_of(s, "Winter concert")["state"] == "known"


def test_r2_1_the_emails_own_other_writes_are_left_out_only_by_their_own_uid(s):
    get(s, "Conferences", "The Grade 2 conference is Nov 12 at 4:00 PM. The Grade 3 conference is Nov 12 at 4:20 PM.",
        item("Grade 2 conference", "2026-11-12", "16:00"), item("Grade 3 conference", "2026-11-12", "16:20"))
    assert len(family(s)) == 2


def old_row(s, at):
    import hashlib
    old = hashlib.sha256(b"<1@mail.example>|2026-11-12|parent conference").hexdigest()[:32]
    s.ledger.db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, batch, created_at, sender,"
                        " place, cal, at) VALUES(?,'<1@mail.example>','Parent conference','2026-11-12','event','ask','e',"
                        "NULL,'2026-10-20T12:00:00+00:00',?,'','family',?)", (old, OFFICE, at))
    s.ledger.db.commit()
    s.md._seen = frozenset
    get(s, "Conferences", "One parent conference is Nov 12 at 4:00 PM. The other parent conference is Nov 12 at 4:20 PM.",
        item("Parent conference", "2026-11-12", "16:00"), item("Parent conference", "2026-11-12", "16:20"))
    return old, {r["key"]: dict(r) for r in s.ledger.db.execute("SELECT * FROM mail_dates WHERE what='Parent conference'")}


def test_r2_4_an_old_row_with_its_time_takes_only_that_slot_and_the_other_is_kept(s):
    old, got = old_row(s, "16:00")
    [new] = set(got) - {old}
    assert got[old]["state"] == "ask" and got[new]["at"] == "16:20" and got[new]["state"] == "ask"
    assert "4:20 PM" in only_a_card(s)                              # two by that name on one day: it asks


def test_r2_4_an_old_row_with_no_time_and_two_slots_asks(s):
    old, got = old_row(s, None)
    assert len(got) == 3 and family(s) == [] and not any(r["state"].startswith("fam_") for r in got.values())


def test_r2_5_a_past_day_whose_read_fails_is_kept_and_retried_then_told_with_undo(s):
    back = failing(s, "GET", "PUT")
    get(s, "Hat day", "Hat day is Wednesday, Oct 21.", item("Hat day", "2026-10-21"))
    s.clock.advance(hours=16)                                       # 1 AM, the next day
    tick(s, minutes=2)
    assert row_of(s, "Hat day")["state"] == "fam_add" and told(s) == []
    tick(s, hours=6)                                                # 7 AM: still within RETRY_FOR
    assert row_of(s, "Hat day")["state"] == "fam_add" and told(s) == []
    tick(s, hours=3)
    [(text, buttons)] = told(s)
    assert text.startswith("<b>Its day went by while Family couldn't be read") and buttons == ["Undo"]
    back()


def test_r2_6_a_mail_stored_by_round_1_keeps_its_key_when_read_again(s):
    import hashlib
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    round1 = hashlib.sha256(f"<1@mail.example>|2026-12-10|winter concert|{OFFICE}|18:30".encode()).hexdigest()[:32]
    assert [r["key"] for r in s.ledger.db.execute("SELECT key FROM mail_dates WHERE what='Winter concert'")] == [round1]
    f = mail_dates.Found("Winter concert", date(2026, 12, 10), "event", at="18:30", school=OFFICE, direct=True,
                         proven=True)
    assert mail_dates._key("<1@mail.example>", f) == round1 == mail_dates._key(
        "<1@mail.example>", mail_dates.replace(f, proven=False, direct=False))
    told(s)
    s.ledger.set_meta("mail_last_uid", "0")
    s.md._seen = frozenset                                          # read again
    for _ in range(4):
        tick(s, minutes=3)
    assert [r["key"] for r in s.ledger.db.execute("SELECT key FROM mail_dates WHERE what='Winter concert'")] == [round1]
    assert family(s) == PUT and told(s) == []


def test_r2_7_the_days_cap_counts_writes_after_his_midnight_in_a_zone_ahead_of_utc(s):
    s.md.tz = "Australia/Brisbane"                                  # +10:00
    s.clock.advance(hours=2)                                        # 15:00 UTC: 1 AM there
    many = [(f"{w} day", f"2027-01-{n:02d}") for n, w in enumerate(
        "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand Frost Moss Fern Clay".split(), 11)]
    for part in (many[:9], many[9:]):
        get(s, f"School {part[0][0]}", " ".join(f"{w} Jan {d[-2:]}." for w, d in part), *(item(w, d) for w, d in part))
    assert len(family(s)) == 15
    get(s, "School Mint", "Mint day Jan 27.", item("Mint day", "2027-01-27"))
    assert len(family(s)) == 15 and any("more than I add" in t for t, _ in told(s))


# -- 0.29.22: mail he needn't act on is only logged -----------------------------------------------------------------------

SCHOOL = f"Maple School <{OFFICE}>"


def unread(why, subject="Card statement", days=("2026-11-09",), sender="Shop <billing@store.example>", n=1, **flags):
    return {"why": why, "id": f"<{n}@store.example>", "sender": sender, "subject": subject, "days": list(days), **flags}


def quiet_lines(caplog):
    return [r.getMessage() for r in caplog.records if r.getMessage().startswith("mail not said to him:")]


def keep(s, *new):
    with s.ledger.tx() as db:
        s.md.school.hold(new, db)


@pytest.mark.parametrize("u", [
    unread("undated", days=(), school=True, off=False), unread("failed", school=False), unread("below", school=False),
    unread("rest", school=False), unread("below", days=(), school=True, off=False), unread("rest", days=(), school=True, off=False),
    unread("one", days=(), school=True, off=False), unread("named", days=(), school=True, off=False)],
    ids=lambda u: f"{u['why']}-{'school' if u['school'] else 'other'}{'-no day' if not u['days'] else ''}")
def test_an_email_for_each_quiet_case_sends_nothing_and_logs_one_line(s, caplog, u):
    caplog.set_level("INFO", logger="harness.school_dates")
    keep(s, {**u, "subject": "Your statement\nis ready " + "x" * 100})
    tick(s)
    [line] = quiet_lines(caplog)
    subject = "(subject withheld)" if u["why"] in ("private", "named") else f"Your statement is ready {'x' * 56}"
    assert told(s) == [] and line == f"mail not said to him: {u['why']}, from store.example: {subject}"
    assert json.loads(s.ledger.get_meta(school_dates.UNREAD)) == []
    [event] = [json.loads(r["detail"]) for r in s.ledger.db.execute("SELECT detail FROM events WHERE kind='mail_unread_quiet'")]
    assert event == {"why": u["why"], "from": "store.example", "id": "<1@store.example>"}
    tick(s, hours=24)
    assert told(s) == [] and len(quiet_lines(caplog)) == 1


@pytest.mark.parametrize("u, writes", [
    (unread("undated", "The winter concert", (), SCHOOL, school=True, off=True), ""),
    (unread("failed", "Maple School news", ("2026-12-10",), SCHOOL, school=True), "\nIt writes Thu Dec 10."),
    (unread("below", "School family night", ("2026-11-09",), SCHOOL, school=True), "\nIt writes Mon Nov 9."),
    (unread("private", "A note", ("2026-11-09",), SCHOOL, school=True), "\nIt writes Mon Nov 9.")])     # 0.29.22: said, as before
def test_a_school_email_that_may_change_his_plans_is_still_said_in_its_words(s, caplog, u, writes):
    caplog.set_level("INFO", logger="harness.school_dates")
    keep(s, u)
    tick(s)
    assert told(s) == [(f"<b>{school_dates._WHY[u['why']]}:</b> {u['subject']}\nFrom: Maple School &lt;{OFFICE}&gt;{writes}"
                        "\n\nNone of this went on a calendar.", [])] and quiet_lines(caplog) == []


def test_a_class_line_and_an_off_line_are_still_said_as_before(s, caplog):
    caplog.set_level("INFO", logger="harness.school_dates")
    keep(s, unread("class", "Pottery news", ["2026-12-10"], SCHOOL))
    tick(s)
    assert told(s) == [(f"<b>{school_dates._WHY['class']}:</b> Pottery news\nFrom: Maple School &lt;{OFFICE}&gt;\n"
                        "Not on a calendar: Thu Dec 10.", [])]
    s.ledger.set_meta(school_dates._FOLDED, "")
    keep(s, unread("off", "Maple School news", ["2026-11-19"], SCHOOL, n=2, school=False))
    tick(s)
    assert told(s) == [(f"<b>{school_dates._WHY['off']}:</b> Maple School news\nFrom: Maple School &lt;{OFFICE}&gt;\n"
                        "It writes Thu Nov 19.", [])] and quiet_lines(caplog) == []


def test_a_mixed_batch_sends_only_what_may_change_his_plans(s, caplog):
    caplog.set_level("INFO", logger="harness.school_dates")
    keep(s, unread("private", "A note", n=1, school=True), unread("class", "Pottery news", ["2026-12-10"], SCHOOL, n=2, school=True),
         unread("below", "Re: Our order", n=3, school=False), unread("off", "Maple School news", ["2026-11-19"], SCHOOL, n=4, school=True),
         unread("rest", "Book fair", ["2026-12-17"], n=5, school=False), unread("failed", "Receipt", n=6, school=False),
         unread("rest", "School fair", ["2026-12-18"], SCHOOL, n=7, school=True))
    tick(s)
    [(said, buttons)] = told(s)
    assert not buttons and said.count("<b>") == 4 and all(x in said for x in ("A note", "Pottery news", "Maple School news", "School fair", "Fri Dec 18"))
    assert said.startswith(f"<b>{school_dates._WHY['private']}:</b> A note\n") and "None of this went on a calendar." in said  # 0.29.22
    assert not any(x in said for x in ("Re: Our order", "Book fair", "Receipt"))
    assert [x.split(":")[1].split(",")[0].strip() for x in quiet_lines(caplog)] == ["below", "rest", "failed"]


def test_lines_kept_before_the_switch_are_sorted_once_by_the_new_rule(s, caplog):
    """One kept before 0.29.22 has no school flag: it counts as from school, and an undated one as called off (toward saying);
    so does a rest one with no days (second round), which is said. A named or one entry has no off flag: it counts as called off,
    so it's said too, exactly once."""
    caplog.set_level("INFO", logger="harness.school_dates")
    s.clock.advance(hours=14)                                               # 11 PM: nothing is said at night, but the log is written
    s.ledger.set_meta(school_dates.UNREAD, json.dumps([
        unread("named", "Picnic", [], n=1), unread("undated", "No class today", [], SCHOOL, n=2), unread("failed", "Receipt", n=3),
        unread("rest", "Book fair", ["2026-12-17"], n=4), unread("rest", "Bake sale", [], n=5),
        unread("class", "Pottery news", ["2026-12-10"], SCHOOL, n=6), unread("one", "Practice", [], SCHOOL, n=7)]))
    tick(s)
    assert told(s) == [] and quiet_lines(caplog) == []
    assert [u["why"] for u in json.loads(s.ledger.get_meta(school_dates.UNREAD))] == ["named", "undated", "failed", "rest", "rest",
                                                                                        "class", "one"]
    tick(s, hours=10)
    said = "".join(x for x, _ in told(s))
    assert all(said.count(f":</b> {x}\n") == 1 for x in ("Picnic", "No class today", "Receipt", "Book fair", "Bake sale", "Pottery news",
                                                          "Practice"))
    assert json.loads(s.ledger.get_meta(school_dates.UNREAD)) == []
    tick(s, hours=24)
    assert told(s) == [] and quiet_lines(caplog) == []                      # once only


# -- 0.29.23: a day in words code can't place is said for "one" and "named" ----------------------------------------------

def kept_from(why, subject, own, rest=""):
    m = mail_dates.Message(1, "<1@store.example>", SCHOOL, subject, datetime(2026, 10, 21, 8, 0), own=own, rest=rest, school=True)
    return mail_dates._unread(why, m, ())


@pytest.mark.parametrize("why, subject, own, said", [
    ("named", "Class party", "Hi, Pim's class party is next Friday. Please bring a snack.", True),
    ("named", "Class party", "Hi, Pim's class party was lovely. Thank you for the snacks.", False),
    ("one", "Pickup", "Dear Juniper family, pickup moves to tomorrow at the side gate.", True),
    ("one", "Pickup", "Dear Juniper family, thank you for helping at pickup.", False)])
def test_a_one_or_named_email_with_a_day_in_words_is_said(s, caplog, why, subject, own, said):
    caplog.set_level("INFO", logger="harness.school_dates")
    u = kept_from(why, subject, own)
    assert u["days"] == [] and not u["off"] and u["soon"] is said and school_dates.quiet(u) is not said
    keep(s, u)
    tick(s)
    assert bool(told(s)) is said and bool(quiet_lines(caplog)) is not said


def test_a_one_or_named_entry_kept_before_the_soon_mark_is_judged_as_today():
    for why in ("one", "named"):
        assert school_dates.quiet(unread(why, days=(), school=True, off=False))
        assert not school_dates.quiet(unread(why, days=(), school=True, off=True))
        assert not school_dates.quiet(unread(why, school=True, off=False))
        assert not school_dates.quiet(unread(why, days=(), school=True, off=False, soon=True))


@pytest.mark.parametrize("rest", ["Thanks,\nMs. Ferrow\nOffice open Monday to Friday", "Thanks,\nMs. Ferrow\n> See you tomorrow!"])
def test_a_named_email_whose_day_words_are_only_under_the_closing_stays_quiet(s, caplog, rest):
    caplog.set_level("INFO", logger="harness.school_dates")
    u = kept_from("named", "Class party", "Hi, Pim's class party was lovely. Thank you for the snacks.", rest)
    assert u["soon"] is False and school_dates.quiet(u)
    keep(s, u)
    tick(s)
    assert told(s) == [] and quiet_lines(caplog)


def test_only_one_and_named_entries_carry_the_soon_mark():
    assert all("soon" not in kept_from(why, "Fair", "The fair is next Friday.") for why in ("undated", "below", "rest", "failed"))


def test_a_childs_name_in_the_subject_never_reaches_the_log(s, caplog):
    caplog.set_level("DEBUG")
    keep(s, unread("named", "Wren's picnic", (), n=1, school=True, off=False), unread("private", "Otis is unwell", n=2, school=True))
    tick(s)
    assert quiet_lines(caplog) == ["mail not said to him: named, from store.example: (subject withheld)"]
    [(said, _)] = told(s)                                                   # 0.29.22: a private one is said to him, as before
    assert said.startswith(f"<b>{school_dates._WHY['private']}:</b> Otis is unwell\n") and "Wren" not in said
    assert "Wren" not in caplog.text and "Otis" not in caplog.text


@pytest.mark.parametrize("sender, domain", [("Shop <billing@store.example>", "store.example"), ("Shop billing", "-"),
                                            ("billing at store.example", "-"), ("", "-")])
def test_the_log_gives_only_the_senders_domain(s, caplog, sender, domain):
    caplog.set_level("INFO", logger="harness.school_dates")
    keep(s, unread("failed", "Receipt", sender=sender, school=False))
    tick(s)
    assert quiet_lines(caplog) == [f"mail not said to him: failed, from {domain}: Receipt"]


def test_a_crash_before_the_log_line_still_leaves_which_email_it_was(s, monkeypatch):
    keep(s, unread("failed", "Receipt", n=7, school=False))
    monkeypatch.setattr(s.md.school, "_log_quiet", lambda u: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        s.md.school._unread()
    [event] = [json.loads(r["detail"]) for r in s.ledger.db.execute("SELECT detail FROM events WHERE kind='mail_unread_quiet'")]
    assert event["id"] == "<7@store.example>" and json.loads(s.ledger.get_meta(school_dates.UNREAD)) == []


def test_a_drop_that_rolls_back_writes_no_log_line(s, caplog, monkeypatch):
    caplog.set_level("INFO", logger="harness.school_dates")
    tick(s)
    keep(s, unread("failed", "Receipt", school=False))
    real = s.ledger.set_meta

    def fails(key, value, db=None):
        if key == school_dates.UNREAD:
            raise RuntimeError("disk")
        return real(key, value, db)
    monkeypatch.setattr(s.ledger, "set_meta", fails)
    with pytest.raises(RuntimeError):
        s.md.school._unread()
    assert quiet_lines(caplog) == [] and not s.ledger.db.execute("SELECT 1 FROM events WHERE kind='mail_unread_quiet'").fetchall()
    monkeypatch.setattr(s.ledger, "set_meta", real)
    s.md.school._unread()
    assert len(quiet_lines(caplog)) == 1 and json.loads(s.ledger.get_meta(school_dates.UNREAD)) == []

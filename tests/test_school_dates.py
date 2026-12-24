"""0.29.4: a date in mail from the kids' school or a teacher goes on Family with no tap; anything unclear keeps its card.

The whole road runs here: raw emails over a fake IMAP, Gmail's verdict read by the real code, a fake iCloud and a fake
Google. The model's reading is a table (ANSWERS by subject): what it would say of each made-up email, so these tests
show what plain code does with that reading, right or wrong. Whether it reads that way is for a live check. All names,
schools and addresses are invented. Today is Wed Oct 21, 2026, 9 AM."""
import json
import re
from datetime import date

import pytest

from harness import choices, mail_dates, school_dates
from harness.mail_dates import MailDates, Mailbox
from harness.school_dates import listed, stated
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from fakes import SyncExecutor
from test_family_add import on, rig  # noqa: F401
from test_family_copy import GMAIL, TZ
from test_family_gmail import g  # noqa: F401
from test_mail_dates import Engine

OFFICE = "office@maple.example"
TEACHER = "r.lane@maple.example"


def item(what, day, time="", *, kind="event", school=True, sure=True, moved=False, cancelled=False, was=""):
    return {"what": what, "date": day, "kind": kind, "time": time, "rescheduled": moved, "address": "", "school": school,
            "sure": sure, "cancelled": cancelled, "was": was}


def raw(n, subject, text, frm=OFFICE, *, name="Maple School", proven=True, extra="", kind="plain"):
    domain = frm.rpartition("@")[2]
    verdict = "pass" if proven else "fail"
    return (f"Authentication-Results: mx.google.com; dkim={verdict} header.i=@{domain} header.s=s1 header.b=abc; "
            f"dmarc={verdict} (p=NONE sp=NONE dis=NONE) header.from={domain}\r\n"
            f"From: {name} <{frm}>\r\nSubject: {subject}\r\nDate: Tue, 20 Oct 2026 08:00:00 -0400\r\n"
            f"Message-ID: <{n}@mail.example>\r\n{extra}Content-Type: text/{kind}; charset=utf-8\r\n\r\n{text}").encode()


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


LISTED = f"{OFFICE}, {TEACHER}, coach@rec.example"


def options(s, **kw):
    """His App options: the school's office, one teacher and a coach listed, unless given."""
    (s.data / "options.json").write_text(json.dumps({"school_senders": LISTED, **kw}))


@pytest.fixture
def s(g, tmp_path):
    """His mail and calendars, with the school's office and one teacher listed in school_senders."""
    g.inbox, g.engine, g.data = Inbox(), Engine(), tmp_path / "data"
    g.data.mkdir()
    g.md = MailDates(g.ledger, g.client, SyncExecutor(), address=lambda: GMAIL, password=lambda: "abcdefghijklmnop",
                     engine_fn=lambda: g.engine, writes_on=lambda: True, tz=TZ, sleep=lambda s: None,
                     mailbox=lambda a, p: Mailbox(a, p, connect=lambda: g.inbox), family=g.fa.client,
                     data_dir=str(g.data))
    g.md.bind(1)
    g.md.to_family = lambda title, day, start: True
    options(g)
    g.icloud.events.clear()
    return g


def tick(s, **later):
    if later:
        s.clock.advance(**later)
    s.md.run(paused=False)


GONE = [item("Acorn hunt", "2026-10-01"), item("Cider stand", "2026-10-02")]


def rows(text):
    """A list: each sentence on a line of its own, between two dates gone by."""
    lines = [p.rstrip(".") for line in text.split("\n") for p in re.split(r"(?<=[.!?]) (?=[A-Z\d])", line)]
    return "\n".join(["Oct 1: Acorn hunt", *lines, "Oct 2: Cider stand"])


def get(s, subject, text, *items, frm=OFFICE, running=False, **kw):
    """One email arrives, is read, and what comes of it is acted on. A text of one line comes as a list, unless `running`."""
    if "\n" not in text and not running and "kind" not in kw:
        text, items = rows(text), [*items, *GONE]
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

Thank you,
The Maple School office"""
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
])
def test_dates_one_to_a_line_all_go_on(s, text, items, kind):
    get(s, "Maple School news", text, *items, kind=kind)
    assert len(family(s)) == len(items) and [b for _, b in told(s)] == [["Undo these"]]


@pytest.mark.parametrize("text, items, kind", [
    (PARAGRAPH, IN_PARAGRAPH, "plain"), (f"<div>{PARAGRAPH}</div>", IN_PARAGRAPH, "html"), (NEWSLETTER, TEN, "plain"),
    (CONCERT_TEXT, [CONCERT], "plain"), (CONCERT_TEXT[:-1], [CONCERT], "plain"),
    (f"{rows('Hats and scarves')}\n\n{CONCERT_TEXT}", [CONCERT, *GONE], "plain"),
    (f"{rows('Dec 10: Winter concert, 6:30 PM')}\n\n{CONCERT_TEXT}", [CONCERT, *GONE], "plain")])
def test_dates_in_running_text_always_ask(s, text, items, kind):
    get(s, "Maple School news", text, *items, running=True, kind=kind)
    assert family(s) == [] and {tuple(b) for _, b in told(s)} == {("Apply", "Leave it")}


LONG = "Book fair Dec 7\n" + "Books are on sale in the library\n" * 200


@pytest.mark.parametrize("text, kind, asks", [
    ("Book fair\nDec 7\nto Dec 11", "plain", True), ("Book fair opens Dec 7\n\nin the library\n\nCloses Dec 11", "plain", True),
    ("<p>Book fair opens Dec 7</p><p>Closes Dec 11</p>", "html", True), ("<li>Book fair Dec 7<br>through Friday</li>", "html", True),
    ("<p>Book fair Dec 7</p><p>in the library</p>", "html", False),
    (LONG, "plain", False), (LONG + "Closes Dec 11", "plain", True), (LONG + LONG.split("\n", 1)[1] * 10 + "Closes Dec 11", "plain", True)])
def test_a_range_over_more_than_one_line_asks_however_far_its_end(s, text, kind, asks):
    gone = "<p>Oct 1: Acorn hunt</p><p>Oct 2: Cider stand</p>" if kind == "html" else "Oct 1: Acorn hunt\nOct 2: Cider stand\n"
    get(s, "School book fair", gone + text, item("Book fair", "2026-12-07"), *GONE, kind=kind)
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
    ("a reply chain", "RE: Field trip", "Works for us! On Tue, Oct 20, Maple School wrote: The trip is Nov 9.",
     [item("Field trip", "2026-11-09")], TEACHER, {}, None),
    ("a reply by its header", "Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09")], TEACHER,
     {"extra": "In-Reply-To: <a@b.example>\r\n"}, None),
    ("a forward by its subject alone", "Fwd: Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09")], OFFICE, {},
     None),
    ("a forward in the text", "Field trip", "FYI ---------- Forwarded message --------- From: A Parent The trip is Nov 9.",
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
    ("a date the model isn't sure of", "Field trip", "The trip is Nov 9.", [item("Field trip", "2026-11-09", sure=False)],
     OFFICE, {}, None),
    ("a day the email never writes", "Field trip", "The trip is a week from Monday.", [item("Field trip", "2026-11-02")],
     OFFICE, {}, None),
    ("something every week", "Library", "Library is every Monday from Nov 9.", [item("Library books", "2026-11-09")],
     OFFICE, {}, None),
    ("a time the email never writes", "Field trip", "The trip is Nov 9, after lunch.",
     [item("Field trip", "2026-11-09", "13:00")], OFFICE, {}, None),
])
def test_made_up_mails(s, name, subject, text, items, frm, kw, lands):
    """`lands`: what goes on Family by itself; None: a card, as before."""
    get(s, subject, text, *items, frm=frm, **kw)
    if lands is None:
        only_a_card(s)
        return
    assert family(s) == lands
    assert [b for _, b in told(s)] == ([["Undo"]] if lands else [])


N = "2026-11-09"                                            # a Monday


@pytest.mark.parametrize("text, day, at, ok", [
    ("Nov 9", N, "", True), ("the 9th of November", N, "", True), ("Monday, November 9th, 2026", N, "", True),
    ("Weekly news: Nov 9", N, "", True), ("This month: Nov 9", N, "", False), ("Dec 10, 5th grade concert", "2026-12-10", "", True),
    ("Friday, Nov 9", N, "", False), ("Nov 9, 2025", N, "", False), ("June 9", "2027-06-09", "", False),
    ("June 9, 2027", "2027-06-09", "", True), ("Nov 19", N, "", False), ("2/11/9", N, "", False),
    ("Nov 9, Mondays", N, "", False), ("Ask Mary 5 questions", "2027-03-05", "", False),
    ("The trip is May 5, 2027", "2027-05-05", "", True), ("Maybe 5 of you can help", "2027-05-05", "", False), ("you may 5, 2027", "2027-05-05", "", False),
    # a time that itself says AM or PM, noon or midnight, or a bare one from 12:00 to 3:59
    ("6:30 PM on Nov 9", N, "18:30", True), ("Nov 9 - 10 AM", N, "10:00", True), ("Nov 9 at 6 p.m. in the gym", N, "18:00", True),
    ("Nov 9 at noon", N, "12:00", True), ("Nov 9 at midnight", N, "00:00", True), ("Nov 9, 9 AM to noon", N, "09:00", True),
    ("Nov 9, 6 PM - 7:30 PM", N, "18:00", True), ("Nov 9 at 1:30", N, "13:30", True), ("Nov 9 at 12:15", N, "12:15", True),
    ("Nov 9 at 1:30", N, "01:30", False), ("Nov 9, 12:00 to 12:30 AM", N, "12:00", False), ("Nov 9 at 12:00 midnight", N, "12:00", False), ("Nov 9 at 12:00 to 6:00 AM", N, "12:00", False),
    ("11/9 at 6:00-7:30 PM", N, "18:00", True), ("Nov 9, 9:00 to 11:30 a.m.", N, "09:00", True),
    ("Nov 9, 12:30 to 2:00 PM", N, "12:30", True), ("Nov 9, 9:00 to 3:00 PM", N, "09:00", False),
    ("Nov 9, 9:00 to 3:00 PM", N, "21:00", False), ("Nov 9, 11:00 to 12:30 PM", N, "11:00", False),
    ("Nov 9, 6:00-7:30", N, "18:00", False), ("Nov 9, 6:00, then 7:30 PM", N, "18:00", False), ("Nov 9, 11-1 PM", N, "11:00", False), ("Nov 9 at 9:15", N, "09:15", False),
    ("Nov 9 at 9:15", N, "", False), ("Nov 9 at 6:00", N, "18:00", False), ("Nov 9 at 13:30", N, "13:30", False),
    ("Nov 9 at 6", N, "18:00", False), ("Nov 9 at 6", N, "", False), ("Nov 9 at 6 PM", N, "19:00", False),
    ("Nov 9 at 8:00, doors at 7:30 PM", N, "19:30", False),
    # another day's time is not its own
    ("Concert Dec 10 at 6:30 PM. Picture day Dec 11 at 8:00 AM.", "2026-12-11", "18:30", False),
    ("The concert is Dec 10. It starts at 6:30 PM.", "2026-12-10", "18:30", False),
    # more days than one never land as one
    ("Book fair Dec 7-11 in the library", "2026-12-07", "", False), ("Dec 7-11: book fair", "2026-12-07", "", False),
    ("Book fair 12/7-12/11", "2026-12-11", "", False), ("Dec 21 - Jan 1: winter break", "2026-12-21", "", False),
    ("Dec 7 through Friday, Dec 11", "2026-12-11", "", False), ("Dec 7, 8 and 9", "2026-12-07", "", False),
    ("Between Dec 7 and Dec 11", "2026-12-11", "", False), ("Dec 7 at 6 PM to Dec 8 at 9 AM", "2026-12-07", "18:00", False),
    ("Book fair the week of Dec 7", "2026-12-07", "", False), ("Movie night Dec 10 to Dec 12", "2026-12-10", "", False),
    ("moved to Dec 10 through Dec 12", "2026-12-10", "", False),
    ("Book fair starts Dec 7 in the library and runs through Dec 11", "2026-12-07", "", False)])
def test_only_a_day_and_its_own_time_as_the_email_writes_them(text, day, at, ok):
    assert stated(rows(f"Zoo visit: {text}"), date.fromisoformat(day), at, date(2026, 10, 21), "Zoo visit", GONE) is ok


OTHERS = [item("Book fair", "2026-12-07"), item("School play", "2026-12-11"), item("Soon", "soon"), item("Later", None), "?",
          *GONE]


@pytest.mark.parametrize("text, day, ok", [
    ("The book fair has moved to the library and runs Dec 7 to Dec 11.", "2026-12-07", False),
    ("The book fair has moved to the library and runs Dec 7 to Dec 11.", "2026-12-11", False),
    ("The book fair, postponed last month, is Dec 7 to Dec 11.", "2026-12-07", False),
    ("We changed the plan: the book fair is December 7 to December 9.", "2026-12-07", False),
    ("Book fair rescheduled: December 7 until December 9.", "2026-12-07", False),
    ("Book fair moved: December 7-9.", "2026-12-07", False), ("Book fair starts Dec 7 and ends Dec 11.", "2026-12-07", False),
    ("The book fair is Dec 7 and Dec 11.", "2026-12-07", False), ("The book fair is Dec 7 or Dec 11.", "2026-12-11", False),
    ("The Dec 7 book fair is now Dec 11.", "2026-12-11", False), ("The Dec 7 book fair is now Dec 11.", "2026-12-07", False),
    ("The book fair moved from Dec 7 to Dec 11.", "2026-12-11", False), ("The book fair is now Dec 7.", "2026-12-07", False),
    ("The book fair has moved to Dec 7.", "2026-12-07", False), ("We moved the book fair to Dec 7.", "2026-12-07", False),
    ("Not Dec 7 but Dec 11 is the book fair.", "2026-12-07", False),
    ("The book fair runs from Dec 7 on.", "2026-12-07", False), ("Book fair help is needed starting Dec 7.", "2026-12-07", False),
    ("The book fair is Monday to Dec 11.", "2026-12-11", False),
    ("Book fair Dec 7 (Mon) to Dec 11 (Fri)", "2026-12-07", False), ("The book fair opens Dec 7; it closes Dec 11.", "2026-12-07", False),
    ("The book fair kicks off Dec 7 and wraps up Dec 11.", "2026-12-07", False),
    # days next to its own that nobody accounts for, or that no date writes
    ("The book fair opens Dec 7. It closes Dec 11.", "2026-12-07", False), ("The book fair opens Dec 7. Come by! It closes Dec 11.", "2026-12-07", False),
    ("The book fair opens Dec 7. Last call is Friday.", "2026-12-07", False), ("The book fair opens Dec 7. See you Monday!", "2026-12-07", False),
    ("The book fair opens Dec 7. The 11th is the end.", "2026-12-07", False), ("Book fair Dec 7. Ends the eleventh.", "2026-12-07", False),
    ("The book fair opens Dec 7 and ends in January.", "2026-12-07", False), ("The book fair opens Dec 7. It goes on all week.", "2026-12-07", False),
    ("The book fair opens Dec 7. Come by! It goes on all week.", "2026-12-07", False), ("Three days of books! The book fair opens Dec 7.", "2026-12-07", False),
    ("The book fair opens Dec 7.\n\nOpen daily.", "2026-12-07", False),
    ("The book fair opens Dec 7.\n\nThank you.\n\nOffice hours: Monday to Friday", "2026-12-07", False),
    ("The book fair opens Dec 7! Help us set up. Bring a friend. We pack up on the 11th.", "2026-12-07", False),
    ("The play is Dec 11. Come early. Bring a friend. The book fair is Dec 7.", "2026-12-07", False),   # round 2: no list
    ("The book fair opens Dec 7. Open daily.", "2026-12-07", False), ("The book fair opens Dec 7. Weeks of fun.", "2026-12-07", False),
    ("The book fair is a two-day event, Dec 7.", "2026-12-07", False), ("Book fair Dec 7 until winter break.", "2026-12-07", False),
    ("The book fair opens Dec 7 and closes before winter break.", "2026-12-07", False), ("Book fair Dec 7 onward.", "2026-12-07", False),
    ("The book fair is open as of Dec 7.", "2026-12-07", False), ("Book fair Dec 7. It ends the twenty-third.", "2026-12-07", False),
    ("The book fair is Dec 7 and the night after.", "2026-12-07", False), ("Book fair Dec 7. Open all year.", "2026-12-07", False),
    ("The book fair is Dec 7 until 3 PM.", "2026-12-07", False), ("The book fair is Dec 7 for grades 3-5 in room 12.", "2026-12-07", True),
    ("Weekly news: the book fair is Dec 7.", "2026-12-07", True), ("The book fair is Dec 7, 8 to go.", "2026-12-07", False),
    # another thing's day, in its own sentence with its name, is accounted for
    ("The book fair is Dec 7. The play is Dec 11.", "2026-12-07", True), ("The play is Dec 11. The book fair is Dec 7.", "2026-12-07", True),
    ("The book fair is Dec 7. Fri, Dec 11: play", "2026-12-07", True), ("The book fair is Dec 7. Thu, Dec 11: play", "2026-12-07", False),
    ("The book fair is Dec 7. The play is Dec 12.", "2026-12-07", False), ("The book fair is Dec 7. We close Dec 11.", "2026-12-07", False),
    ("The book fair is Dec 7. The book fair ends with the play on Dec 11.", "2026-12-07", False),
    ("The book fair opens Dec 7. It ends with a play on Dec 11.", "2026-12-07", False),
    ("The book fair is Dec 7 and the play is Dec 11.", "2026-12-07", False), ("Dec 11 play, Dec 7 book fair.", "2026-12-07", False),
    ("The book fair has moved to the library and opens Dec 7.", "2026-12-07", False),
    ("The book fair has moved to the library. Book fair Dec 7.", "2026-12-07", False)])
def test_a_day_goes_on_only_when_every_day_by_it_is_accounted_for(text, day, ok):
    day = date.fromisoformat(day)
    assert stated(rows(text), day, "", date(2026, 10, 21), "Book fair", OTHERS) is ok
    assert not stated(text, day, "", date(2026, 10, 21), "Book fair", OTHERS)              # never as running text


@pytest.mark.parametrize("text, ok", [
    ("Dec 11: play\nDec 7: book fair\nDec 11: play\nThe 13th: cans", True),
    ("Dec 11: play\nDec 7: book fair\nCans: the 13th\nDec 11: play", False),
    ("Dec 11: play\nCans: the 13th\nDec 7: book fair\nDec 11: play", False),
    ("Dec 7: book fair\nDec 11: play\nThe 13th: cans", False),                            # two lines are no list
    ("Dec 7: book fair\nDec 11: play\nDec 11: play\nThe 13th: book fair ends", False),     # named again further on
    (3 * "Dec 11: play\n" + "The book fair is Dec 7.\nDec 11: play", False),              # a sentence by a list
    (3 * "Dec 11: play\n" + "Books! Book fair Dec 7\nDec 11: play", False),
    ("Dec 11: play\nDec 7: book fair\nDec 11: play\nBring a friend to the fair on Dec 7.", False),
    ("Dec 11: play\nDec 7: book fair\nBooks!\nCloses Dec 12\nDec 11: play", False)])
def test_a_line_of_a_list_looks_as_far_as_the_next_one_with_a_day(text, ok):
    assert stated(text, date(2026, 12, 7), "", date(2026, 10, 21), "Book fair", OTHERS) is ok


def test_a_range_in_the_subject_asks_too(s):
    get(s, "School book fair Dec 7-11", "The book fair opens Dec 7.", item("Book fair", "2026-12-07"))
    only_a_card(s)


def test_a_name_that_is_itself_more_than_a_day_asks():
    for what, ok in (("Spirit week", False), ("Movie nights", False), ("Spirit day", True)):
        assert stated(rows(f"{what} Dec 14"), date(2026, 12, 14), "", date(2026, 10, 21), what, GONE) is ok
    assert stated(rows("The Halloween parade is Oct 30"), date(2026, 10, 30), "", date(2026, 10, 21), "Halloween parade", GONE)


@pytest.mark.parametrize("text, at", [
    ("The winter concert is Dec 10 at 8:00.", "08:00"), ("The winter concert is Dec 10 at 8:00.", "20:00"),
    ("Prom is Dec 10, 8:00-11:00.", "08:00"), ("Doors open at 7:30 PM. The play is Dec 10 at 8:00.", "08:00"),
    ("Assembly is Dec 10 at 8:30.", "08:30"), ("Fair is Dec 10, 9:00 to 1:00 PM.", "09:00")])
def test_a_time_with_no_am_or_pm_asks_whatever_is_near_it(s, text, at):
    get(s, "School evening", text, item("School evening", "2026-12-10", at))
    assert f"at {'8:00 PM' if at == '20:00' else at.lstrip('0') + ' AM'}" in only_a_card(s)


# -- the first email from a sender, and too many at once ------------------------------------------------------------

def test_a_rain_date_is_a_second_day_so_it_asks(s):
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
    s.inbox.mail[1] = raw(77, "Winter concert", rows(CONCERT_TEXT))
    s.inbox.mail[2] = raw(77, "School gala", rows("Gala is Dec 20."), "x@evil.example")
    s.engine.answers.update({"Winter concert": [CONCERT, *GONE], "School gala": [item("Gala", "2026-12-20"), *GONE]})
    for _ in range(5):
        tick(s, minutes=3)
    assert family(s) == PUT
    cards = [t for t, b in told(s) if b == ["Apply", "Leave it"]]
    assert len(cards) == 1 and "Gala" in cards[0] and "Sent from: x@evil.example" in cards[0]


@pytest.mark.parametrize("second", ["4:20", "4:10"])
def test_two_children_at_one_event_both_get_on(s, second):
    at = f"16:{second[-2:]}"
    get(s, "Conferences", f"One parent conference is Nov 12 at 4:00 PM. The other parent conference is Nov 12 at {second} PM.",
        item("Parent conference", "2026-11-12", "16:00", kind="appointment"),
        item("Parent conference", "2026-11-12", at, kind="appointment"))
    assert len(family(s)) == 2 and "4:00 PM" in (text := told(s)[0][0]) and f"{second} PM" in text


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
        "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand Snow Moss Fern Clay Rose Mint Sky".split(), 11)]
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
    ("The winter concert is put off a week.", concert("2026-12-17", moved=True, sure=False), "Thu Dec 17: On: Winter concert\n"),
    ("The rehearsal is now December 14.", item("Winter concert rehearsal", "2026-12-14", moved=True), "Mon Dec 14: "),
    ("The winter concert on December 10 is cancelled.", concert(cancelled=True), "Thu Dec 10: On: Winter concert\n"),
    ("The winter concert on December 10 at 7:30 PM is cancelled.", concert(time="19:30", cancelled=True), "at 7:30 PM: On: W"),
    ("The winter concert is cancelled.", concert(cancelled=True, sure=False), "Thu Dec 10: On: Winter concert\n"),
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
    get(s, "Conferences", "Ana's parent conference is Nov 12 at 4:00 PM. Ben's parent conference is Nov 12 at 4:20 PM.",
        item("Parent conference", "2026-11-12", "16:00"), item("Parent conference", "2026-11-12", "16:20"))
    told(s)
    get(s, "Conference off", "The parent conference on Nov 12 at 4:20 PM is cancelled.",
        item("Parent conference", "2026-11-12", "16:20", cancelled=True))
    assert len(family(s)) == 2 and "calls this off" in told(s)[0][0]


def test_changes_in_one_email_are_one_message_for_each_kind_beside_its_new_dates(s):
    with_concert(s)
    get(s, "Maple School changes", "The play is Nov 9. The gala has moved to Nov 16 and hat day has moved to Nov 17. "
        "The winter concert on Dec 10 is cancelled.", item("Play", "2026-11-09"), item("Gala", "2026-11-16", moved=True),
        item("Hat day", "2026-11-17", moved=True), concert(cancelled=True))
    assert family(s) == ["20261109 On: Play", *PUT]
    said = told(s)
    assert len(said) == 3 and sum("Gala" in t and "Hat day" in t for t, _ in said) == 1
    assert sum("calls this off" in t for t, _ in said) == 1


def test_a_change_late_in_a_long_email_is_still_said(s):
    odd = [item(f"{w} day", "2026-11-09", sure=False) for w in "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand".split()]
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
    assert family(s) == [] and told(s) == []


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
    assert set(props["required"]) == set(props["properties"]) >= {"school", "sure", "cancelled", "was"}
    assert "judged from the whole email" in mail_dates.SYSTEM
    m = mail_dates.Message(1, "<1@x>", f"School <{OFFICE}>", "Trip", None, "The trip is Nov 9.", OFFICE, rows("The trip is Nov 9."))
    for answer, direct in ((True, True), ("true", False), (None, False)):
        [f] = mail_dates.parse_items({"items": [{**item("Trip", N), "school": answer}, *GONE]}, date(2026, 10, 21), m)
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


@pytest.mark.parametrize("text, at, ok", [
    ("Nov 2: Play\nNov 9: Book fair\nNov 12: Hat day", "", True),
    ("Nov 2: Play\nNov 9: Picture day\nNov 12: Hat day", "", False),                 # another title on its day
    ("Nov 2: Play\nNov 9: Book fair, 6 PM\nNov 12: Hat day", "", False),              # its time missing
    ("Nov 2: Play\nNov 9: Book fair, 6 PM\nNov 12: Hat day", "18:00", True),
    ("Nov 2: Play\nNov 9: Book fair\nNov 9: Book fair\nNov 12: Hat day", "", False),   # two rows match
    ("Nov 2: Play\nNov 9: Book fair, 6 PM\nNov 9: Book fair, 7 PM\nNov 12: Hat day", "", False),
    ("Nov 2: Play\nNov 9: Book fair, 6 PM\nNov 9: Book fair, 7 PM\nNov 12: Hat day", "19:00", True)])
def test_2_each_date_must_match_its_own_one_row_by_words_day_and_time(text, at, ok):
    others = [item("Play", "2026-11-02"), item("Hat day", "2026-11-12"), item("Book fair", N)]
    assert stated(text, date.fromisoformat(N), at, date(2026, 10, 21), "Book fair", others) is ok


@pytest.mark.parametrize("text, ok", [
    ("Nov 2: Play\nNov 9: Book fair\nNov 12: Hat day", True),
    ("Nov 2: Play\nNov 9: Book fair in the\nlibrary\nNov 12: Hat day", False),         # it reads on
    ("Nov 2: Play\nNov 9: Book fair,\nNov 12: Hat day", False),
    ("Nov 2: Play\nNov 9: Book fair opens in the library for every family in the school\nNov 12: Hat day", False),
    ("Nov 2: Play\nNov 9: Book fair, on display all morning\nNov 12: Hat day", False),
    ("Nov 2: Play\nWe hope you can come.\nNov 9: Book fair\nThanks so much.\nNov 12: Hat day", False),   # scattered
    ("Nov 2: Play\n\nNov 9: Book fair\n\nNov 12: Hat day", True)])
def test_3_a_line_that_reads_on_or_stands_apart_is_no_line_of_a_list(text, ok):
    others = [item("Play", "2026-11-02"), item("Hat day", "2026-11-12"), item("Book fair", N)]
    assert stated(text, date.fromisoformat(N), "", date(2026, 10, 21), "Book fair", others) is ok


def test_3_an_exhibit_that_opens_one_day_and_comes_down_later_asks(s):
    get(s, "Art news", "Oct 1: Acorn hunt\nDec 7: Art exhibit opens in the gym\nOct 2: Cider stand\n\n"
        "The display comes down Jan 8.", item("Art exhibit", "2026-12-07"), *GONE)
    only_a_card(s)


def test_3_the_subject_line_is_no_line_of_the_list(s):
    get(s, "Acorn hunt Oct 1", "Nov 9: Zoo visit\nOct 2: Cider stand", item("Zoo visit", N), *GONE)
    only_a_card(s)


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
    get(s, "Hat day", "Hat day is today, Oct 21.", item("Hat day", "2026-10-21"))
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


def test_8_a_message_cut_short_asks_and_carries_no_made_up_line(s, monkeypatch):
    seen, real = [], school_dates.shown
    monkeypatch.setattr(school_dates, "shown", lambda m, *a: seen.append(m) or real(m, *a))
    text = "Oct 1: Acorn hunt\nDec 10: Winter concert at 6:30 PM\nOct 2: Cider stand\n" + "Books are on sale.\n" * 4000
    get(s, "Winter concert", text, CONCERT, *GONE)
    only_a_card(s)
    assert seen[0].cut and seen[0].lines.endswith("\nBo") and "1/1/00" not in seen[0].lines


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
        "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand Snow Moss Fern Clay".split(), 11)]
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
    get(s, "Conferences", "One parent conference is Nov 12 at 4:00 PM. The other parent conference is Nov 12 at 4:20 PM.",
        item("Parent conference", "2026-11-12", "16:00"), item("Parent conference", "2026-11-12", "16:20"))
    assert len(family(s)) == 2


@pytest.mark.parametrize("text, what", [
    ("Nov 2: Play\nWe hope to see you there\nNov 9: Book fair\nBring a friend along\nNov 12: Hat day", "Book fair"),
    ("Nov 2: Play\n\nArt news\n\nNov 9: Book fair\n\nMore news\n\nNov 12: Hat day", "Book fair"),
    ("The art show opens\nNov 9 in the gym: Art show\nNov 10: Play\nNov 12: Hat day", "Art show"),
    ("Nov 2: Play\nNov 9: Book Fair Begin\nNov 12: Hat day", "Book fair"),
    ("Play Nov 2 is for every class\nBook fair Nov 9 fills the library\nHat day Nov 12 is a treat\nso come and join us.",
     "Book fair")])
def test_r2_3_a_list_is_dated_lines_side_by_side_and_anything_else_asks(s, text, what):
    others = [item("Play", "2026-11-02"), item("Play", "2026-11-10"), item("Hat day", "2026-11-12"), item(what, N)]
    assert not stated(text, date.fromisoformat(N), "", date(2026, 10, 21), what, others)
    get(s, "Maple School news", text, *others, running=True)
    assert family(s) == [] and {tuple(b) for _, b in told(s)} == {("Apply", "Leave it")}


def test_r2_3_blank_lines_between_a_lists_lines_are_fine():
    others = [item("Play", "2026-11-02"), item("Hat day", "2026-11-12"), item("Book fair", N)]
    assert stated("News\n\nNov 2: Play\n\nNov 9: Book fair\n\nNov 12: Hat day\n\nThanks!", date.fromisoformat(N), "",
                  date(2026, 10, 21), "Book fair", others)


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
    assert got[old]["state"] == "ask" and got[new]["at"] == "16:20" and got[new]["state"] == "fam_ask"
    assert "4:20 PM" in only_a_card(s)                              # one by that name at another time: it asks


def test_r2_4_an_old_row_with_no_time_and_two_slots_asks(s):
    old, got = old_row(s, None)
    assert len(got) == 3 and family(s) == [] and not any(r["state"].startswith("fam_") for r in got.values())


def test_r2_5_a_past_day_whose_read_fails_is_kept_and_retried_then_told_with_undo(s):
    back = failing(s, "GET", "PUT")
    get(s, "Hat day", "Hat day is today, Oct 21.", item("Hat day", "2026-10-21"))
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
        "Red Blue Green Pink Gold Gray Teal Lime Plum Rust Sand Snow Moss Fern Clay".split(), 11)]
    for part in (many[:9], many[9:]):
        get(s, f"School {part[0][0]}", " ".join(f"{w} Jan {d[-2:]}." for w, d in part), *(item(w, d) for w, d in part))
    assert len(family(s)) == 15
    get(s, "School Mint", "Mint day Jan 27.", item("Mint day", "2027-01-27"))
    assert len(family(s)) == 15 and any("more than I add" in t for t, _ in told(s))


def test_a_block_on_gmail_is_no_second_event_unless_family_cant_be_read(s, monkeypatch):
    """The sync's block carries its Family event's name: it says nothing Family doesn't."""
    def there():
        return sorted(t for t, _ in s.md._on_day(GMAIL, date(2026, 11, 12)))

    def put(uid, title, **private):
        s.google.events[uid] = {"id": uid, "status": "confirmed", "etag": '"1"', "summary": title,
                                "start": {"dateTime": "2026-11-12T16:00:00-05:00"}, "end": {"dateTime": "2026-11-12T17:00:00-05:00"},
                                "extendedProperties": {"private": private}}
    put("hs" + "1" * 32, "Drive to Parent conference", harness="onesync", sync_key="drive_there|family|a|")
    put("his", "Parent conference")
    put("hb" + "2" * 32, "Appt: Checkup", harness="mail_dates")        # a date from his mail still counts
    seed(s, "Conference", "DTSTART:20261112T210000Z", "DTEND:20261112T220000Z")
    assert there() == ["Appt: Checkup", "Conference", "Parent conference"]
    monkeypatch.setattr(s.md.family, "items_between", lambda *a, **k: None)
    assert there() == ["Appt: Checkup", "Drive to Parent conference", "Parent conference"]

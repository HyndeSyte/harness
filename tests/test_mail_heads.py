"""A heads-up card for each new message on the mail thread an appointment was written from (0.25.0).

Each test replays mail as a fixture: what Gmail's All Mail holds, read only past each link's marker. No
model is called anywhere here. All names are invented."""
import itertools
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import pytest

import html

from harness import mail_heads, mail_links, render
from harness.mail_dates import Message, note_id
from harness.mail_heads import AllMail, MailHeads, own_lines
from fake_caldav import no_network  # noqa: F401  (autouse)
from fakes import SyncExecutor, chat_error
from test_family_add import on, rig  # noqa: F401
from test_family_copy import GMAIL, TZ
from test_family_gmail import g  # noqa: F401
from test_mail_dates import read, rig_mail

CLINIC = "Valley Clinic <scheduling@valleyclinic.example>"
CLINIC_AT = "scheduling@valleyclinic.example"
ME = f"Owner <{GMAIL}>"
THREAD = "1278455344230334865"
SOURCE = "<booked-1@valleyclinic.example>"
_GMIDS = itertools.count(1_700_000_000_000_000_001)


@dataclass
class Mail:
    uid: int
    msgid: str
    sender: str
    subject: str
    text: str = ""
    thread: str = THREAD
    draft: bool = False
    sent_label: bool = False
    gmid: str = field(default_factory=lambda: str(next(_GMIDS)))     # Gmail's own id: no rebuild changes it
    date: str = "Mon, 2 Nov 2026 09:00:00 -0500"


class Box:
    """Gmail's All Mail as AllMail answers: a Message-ID's matches; a thread past a UID; a text when asked,
    which is recorded."""
    def __init__(self, validity="9"):
        self.validity_ = validity
        self.messages = []
        self.texts_read = []
        self.threads_read = []
        self.located = []
        self.down = False

    def __call__(self, address, password):
        assert address == GMAIL
        return self

    def add(self, m):
        self.messages.append(m)
        return m

    def _head(self, m):
        return mail_heads.Head(m.uid, m.gmid, m.msgid, m.sender, m.subject, m.thread, m.draft, m.sent_label, m.date)

    def validity(self):
        if self.down:
            raise OSError("unreachable")
        return self.validity_

    def locate(self, msgid):
        self.located.append(msgid)
        return [self._head(m) for m in self.messages if m.msgid == msgid]

    def thread(self, thread, last_uid):
        self.threads_read.append((thread, last_uid))
        return [self._head(m) for m in sorted(self.messages, key=lambda m: m.uid)
                if m.thread == thread and m.uid > last_uid], None

    def text(self, uid):
        self.texts_read.append(uid)
        return next(m.text for m in self.messages if m.uid == uid)

    def close(self):
        pass


# -- the message's own words -------------------------------------------------------------------------

def test_quoted_history_is_left_out_of_a_messages_own_lines():
    gmail = "No thanks, I'll keep the 20th.\n\nOn Tue, Nov 3, 2026 at 9:00 AM Valley Clinic <x@y> wrote:\n> Can we move you?"
    assert own_lines(gmail) == ["No thanks, I'll keep the 20th."]
    wrapped = "Fine by me.\nOn Tue, Nov 3, 2026 at 9:00 AM Valley Clinic\n<x@y> wrote:\n> old"
    assert own_lines(wrapped) == ["Fine by me."]
    outlook = "Works for us.\n\n-----Original Message-----\nFrom: Owner\nSent: Monday\nCan we move you?"
    assert own_lines(outlook) == ["Works for us."]
    block = "See you then.\n________________________________\nFrom: Valley Clinic <x@y>\nSent: Monday, November 2\nTo: Owner\nOld text"
    assert own_lines(block) == ["See you then."]
    inline = "> quoted first\nMy answer\n> more quoted\nsecond line"
    assert own_lines(inline) == ["My answer", "second line"]
    assert own_lines("a\nb\nc\nd\ne\nf") == ["a", "b", "c", "d"]


def test_a_from_line_alone_is_his_own_words():
    assert own_lines("From: the front desk, a note\nWe moved our office.") == [
        "From: the front desk, a note", "We moved our office."]


# -- the reader: All Mail by its flag, read only, drafts and the Sent label marked ----------------------

class IMAP:
    def __init__(self, log, answers):
        self.log = log
        self.answers = answers

    def login(self, a, p):
        self.log.append("login")

    def list(self, ref, pattern):
        return "OK", [b'(\\HasNoChildren) "/" "INBOX"', b'(\\All \\HasNoChildren) "/" "[Gmail]/Alle Nachrichten"']

    def select(self, folder, readonly=False):
        self.log.append(("select", folder, readonly))
        return "OK", [b"3"]

    def status(self, folder, what):
        return "OK", [b'"[Gmail]/Alle Nachrichten" (UIDVALIDITY 9)']

    def uid(self, command, *args):
        self.log.append((command, args))
        return self.answers(command, args)

    def logout(self):
        self.log.append("logout")


def _fetched(uid, thread, labels, flags, frm="Valley Clinic <scheduling@valleyclinic.example>", mid="<7@y>",
             gmid=None, date="Mon, 2 Nov 2026 09:00:00 -0500"):
    """One message's answer to the header fetch, the way imaplib hands it over: the line up to the header
    literal, then the literal; its closing ")" follows as the next item."""
    head = f"From: {frm}\r\nSubject: Re: Physio\r\nDate: {date}\r\nMessage-ID: {mid}\r\n\r\n"
    gm = f"X-GM-MSGID {gmid if gmid is not None else 9000 + uid} " if gmid != "" else ""
    return (f"{uid} (UID {uid} FLAGS ({flags}) {gm}X-GM-THRID {thread} X-GM-LABELS ({labels}) "
            f"BODY[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] {{{len(head)}}}").encode(), head.encode()


def _body(uid, text):
    raw = f"Subject: x\r\n\r\n{text}".encode()
    return (f"{uid} (UID {uid} BODY[]<0> {{{len(raw)}}}").encode(), raw


def test_the_reader_opens_all_mail_read_only_and_marks_drafts_and_sent():
    log = []

    def answers(command, args):
        if command == "SEARCH":
            return "OK", [b"7 8 9 10"]
        if "BODY.PEEK[]" in args[1]:
            return "OK", [_body(7, "Hello\nthere"), b")"]
        return "OK", [_fetched(7, THREAD, '"\\\\Important" "\\\\Sent"', "\\Seen"), b")",
                      _fetched(8, THREAD, '"\\\\Draft"', "\\Seen"), b")",
                      _fetched(9, THREAD, "", "\\Seen \\Draft"), b")",
                      _fetched(10, THREAD, "Sent-ish \\Inbox", "\\Seen"), b")"]

    box = AllMail(GMAIL, "pw", connect=lambda: IMAP(log, answers))
    assert box.validity() == "9"
    heads, stop = box.thread(THREAD, 6)
    assert stop is None
    assert ("select", '"[Gmail]/Alle Nachrichten"', True) in log
    assert ("SEARCH", (None, "UID 7:*", "X-GM-THRID", THREAD)) in log
    assert [(h.uid, h.gmid, h.draft, h.sent_label) for h in heads] == [
        (7, "9007", False, True), (8, "9008", True, False), (9, "9009", True, False), (10, "9010", False, False)]
    assert all("PEEK" in x[1][1] for x in log if isinstance(x, tuple) and x[0] == "FETCH")
    assert box.text(7) == "Hello\nthere"
    box.close()
    assert log.count("login") == 1 and log.count("logout") == 1


def test_only_whole_system_labels_count_for_sent_and_draft():
    """X-GM-LABELS is an IMAP list: a label of his own whose name contains \\Sent or \\Draft is not one."""
    def answers(command, args):
        if command == "SEARCH":
            return "OK", [b"7 8 9"]
        return "OK", [_fetched(7, THREAD, '"Old \\\\Sent mail" Receipts', "\\Seen"), b")",
                      _fetched(8, THREAD, '"\\\\Sent stuff" "My \\\\Draft"', "\\Seen"), b")",
                      _fetched(9, THREAD, '\\Sent "Clinic"', "\\Seen"), b")"]

    box = AllMail(GMAIL, "pw", connect=lambda: IMAP([], answers))
    heads, stop = box.thread(THREAD, 6)
    assert stop is None
    assert [(h.uid, h.sent_label, h.draft) for h in heads] == [(7, False, False), (8, False, False), (9, True, False)]


def test_the_reader_finds_the_source_by_gmails_message_id_search_and_its_exact_header():
    log = []

    def answers(command, args):
        if command == "SEARCH":
            return "OK", [b"3 4"]
        return "OK", [_fetched(3, THREAD, "", "", mid=SOURCE), b")",
                      _fetched(4, "55", "", "", mid="<booked-1@valleyclinic.example.other>"), b")"]

    box = AllMail(GMAIL, "pw", connect=lambda: IMAP(log, answers))
    [h] = box.locate(SOURCE)
    assert (h.uid, h.thread, h.gmid) == (3, THREAD, "9003")
    assert ("SEARCH", (None, "X-GM-RAW", '"rfc822msgid:booked-1@valleyclinic.example"')) in log
    searches = len([x for x in log if isinstance(x, tuple) and x[0] == "SEARCH"])
    assert box.locate('<bad"id@x>') == []                    # never a search with a quote in it
    assert box.locate("<abc>") == []                         # not a well-formed Message-ID: no @
    assert box.locate("<@x>") == [] and box.locate("<a@>") == []
    assert len([x for x in log if isinstance(x, tuple) and x[0] == "SEARCH"]) == searches


def test_a_malformed_message_id_makes_no_link():
    with_at = mail_links.safe_msgid
    assert not with_at("<abc>") and not with_at("<a@b@c>") and not with_at("<a b@c>")
    assert with_at(SOURCE) and with_at("<CAF+x=y_z@mail.gmail.com>")


@pytest.mark.parametrize("case", ["no_gmid", "no_uid", "wrong_thread", "cut_short"])
def test_a_partial_or_inconsistent_answer_is_a_failed_read_and_the_marker_stays_behind_it(case):
    """Each UID asked for must come back whole: its UID, Gmail id, this thread and its header literal.
    Otherwise nothing from it on counts as read; the ones before it do."""
    def answers(command, args):
        if command == "SEARCH":
            return "OK", [b"7 8 9"]
        if "BODY.PEEK[]" in args[1]:
            return "OK", [_body(int(args[0]), "Hi"), b")"]
        eight = {"no_gmid": [_fetched(8, THREAD, "", "", gmid=""), b")"],
                 "no_uid": [],
                 "wrong_thread": [_fetched(8, "4242", "", ""), b")"],
                 "cut_short": [b"8 (UID 8 FLAGS () X-GM-MSGID 9008 X-GM-THRID " + THREAD.encode()]}[case]
        return "OK", [_fetched(7, THREAD, "", ""), b")"] + eight + [_fetched(9, THREAD, "", ""), b")"]

    box = AllMail(GMAIL, "pw", connect=lambda: IMAP([], answers))
    heads, stop = box.thread(THREAD, 6)
    assert [h.uid for h in heads] == [7] and stop == 8
    link = mail_heads.Link("k1", SOURCE, THREAD, "9", 6, frozenset())
    p = mail_heads.read_links(AllMail(GMAIL, "pw", connect=lambda: IMAP([], answers)), [link], GMAIL)
    [r] = p.reads
    assert r.ok and r.short and r.read_to == 7 and [n.uid for n in r.new] == [7]


def test_an_ok_with_no_body_literal_is_a_failed_read_not_an_empty_message():
    def answers(command, args):
        if command == "SEARCH":
            return "OK", [b"7 8"]
        if "BODY.PEEK[]" in args[1]:
            uid = int(args[0])
            return "OK", ([_body(7, "Hi"), b")"] if uid == 7 else [b"8 (UID 8)"])
        return "OK", [_fetched(7, THREAD, "", ""), b")", _fetched(8, THREAD, "", ""), b")"]

    box = AllMail(GMAIL, "pw", connect=lambda: IMAP([], answers))
    box.validity()
    with pytest.raises(mail_heads.Partial):
        box.text(8)
    link = mail_heads.Link("k1", SOURCE, THREAD, "9", 6, frozenset())
    p = mail_heads.read_links(AllMail(GMAIL, "pw", connect=lambda: IMAP([], answers)), [link], GMAIL)
    [r] = p.reads
    assert r.short and r.read_to == 7 and [n.uid for n in r.new] == [7]


def test_a_partial_answer_through_the_controller_keeps_the_marker_and_reads_it_next_pass(cr):
    """End to end: a message Gmail answers only in part makes no card and isn't passed; whole, it's shown."""
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    real = cr.box.thread
    cr.box.thread = lambda thread, last: ([], 8)            # uid 8's answer wasn't whole
    ticks(cr)
    assert heads(cr) == []
    assert cr.ledger.db.execute("SELECT last_uid FROM mail_links").fetchone()["last_uid"] == 3   # the source
    cr.box.thread = real
    ticks(cr)
    assert len(heads(cr)) == 1


# -- the link: only from the exact mail a date was written from ---------------------------------------

ITEM = [{"what": "Physio", "date": "2026-11-20", "kind": "appointment", "time": "15:00"}]


def test_a_written_date_keeps_its_source_mail_and_event_id(g):
    m = Message(1, SOURCE, CLINIC, "Appointment booked", datetime(2026, 10, 20, 12, tzinfo=timezone.utc), "x")
    rig_mail(g, [m], {"Appointment booked": ITEM})
    read(g)
    [link] = g.ledger.db.execute("SELECT * FROM mail_links").fetchall()
    [row] = g.ledger.db.execute("SELECT * FROM mail_dates").fetchall()
    assert (link["source_msgid"], link["event_id"], link["state"]) == (SOURCE, row["event_id"], "new")
    assert link["event_id"] in g.google.live()


def test_a_date_not_written_or_from_a_mail_without_a_message_id_has_no_link(g):
    m = Message(1, SOURCE, CLINIC, "Appointment booked", datetime(2026, 10, 20, 12, tzinfo=timezone.utc), "x")
    rig_mail(g, [m], {"Appointment booked": ITEM}, writes=False)
    read(g)
    assert g.ledger.db.execute("SELECT COUNT(*) FROM mail_links").fetchone()[0] == 0
    with g.ledger.tx() as db:
        mail_links.written(db, g.ledger.now(), key="k9", message_id="uid:4", event_id="m1x")
    assert g.ledger.db.execute("SELECT COUNT(*) FROM mail_links").fetchone()[0] == 0


# -- through the controller: real cards, real taps, the normal Approve ---------------------------------

def hold(ledger, *, key="k1", what="Physio", day="2026-11-20", at="15:00", mid=SOURCE, sender=CLINIC_AT):
    """An appointment from his mail, written onto his Gmail calendar, with its link as the write keeps it."""
    with ledger.tx() as db:
        db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, created_at, at, sender)"
                   " VALUES(?,?,?,?,'appointment','live',?,?,?,?)",
                   (key, mid, what, day, note_id(key), "2026-11-01T00:00:00+00:00", at, sender))
        mail_links.written(db, ledger.now(), key=key, message_id=mid, event_id=note_id(key))


def event(uid, summary, start, end):
    return {"id": uid, "etag": '"1"', "status": "confirmed", "summary": summary,
            "start": {"dateTime": start}, "end": {"dateTime": end},
            "extendedProperties": {"private": {"harness": "mail_dates"}}}


@pytest.fixture
def cr(ledger, tmp_path, clock):
    from test_calendar_change import CRig
    clock.t = datetime(2026, 11, 5, 15, 0, tzinfo=timezone.utc)
    r = CRig(ledger, tmp_path, clock)
    r.box = Box()
    r.heads = MailHeads(ledger, SyncExecutor(), address=lambda: GMAIL, password=lambda: "pw", tz=TZ,
                        mailbox=r.box)
    r.c.mail_heads = r.heads
    r.c.config = None                                       # the controller binds its parts again
    r.uid_ev = note_id("k1")
    r.gmail.events[r.uid_ev] = event(r.uid_ev, "Appt: Physio", "2026-11-20T15:00:00-05:00", "2026-11-20T16:00:00-05:00")
    # Others he has: the same name on another day, and another event that afternoon.
    r.gmail.events["other1"] = event("other1", "Appt: Physio", "2026-11-27T15:00:00-05:00", "2026-11-27T16:00:00-05:00")
    r.gmail.events["other2"] = event("other2", "Dentist", "2026-11-20T17:00:00-05:00", "2026-11-20T18:00:00-05:00")
    hold(ledger)
    r.box.add(Mail(3, SOURCE, CLINIC, "Physio booked", "See you Nov 20 at 3pm."))
    ticks(r)
    return r


def ticks(r, n=2):
    """A pass each: the read interval has gone by."""
    for _ in range(n):
        r.ledger.db.execute("DELETE FROM meta WHERE key='mail_heads_read_at'")
        r.tick()


def heads(r):
    return [s for s in r.bot.sent if s[2] and any(t == "Take it off" for row in s[2] for t, _ in row)]


def approves(r):
    return [s for s in r.bot.sent if s[2] and any(t == "Approve" for row in s[2] for t, _ in row)]


def writes(r):
    return [x for x in r.gmail.log if x[0] in ("change", "drop", "insert")]


def test_the_link_is_found_in_all_mail_and_the_source_itself_is_no_heads_up(cr):
    link = cr.ledger.db.execute("SELECT * FROM mail_links").fetchone()
    assert (link["state"], link["thread"], link["validity"], link["source_uid"]) == ("live", THREAD, "9", 3)
    assert cr.box.located == [SOURCE]
    assert heads(cr) == []


def test_a_provider_asks_to_move_and_his_reply_declines_two_cards_and_nothing_removed(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@valleyclinic.example>", CLINIC, "Re: Physio booked",
                    "Dr. Park is out that day. Could we move you to Nov 24 at 9am?\n\n"
                    "On Mon, Nov 2, 2026 at 9:00 AM Owner wrote:\n> Thanks"))
    cr.box.add(Mail(9, "<m9@gmail.example>", ME, "Re: Physio booked",
                    "No thanks, I'd rather keep the 20th.\n\nOn Wed, Nov 4, 2026 at 10:00 AM Valley Clinic wrote:\n"
                    "> Dr. Park is out that day. Could we move you to Nov 24 at 9am?", sent_label=True))
    ticks(cr)
    first, second = heads(cr)
    assert "Physio, Fri Nov 20 at 3:00 PM" in first[1]
    assert f"From: {render.inert(CLINIC_AT)}" in first[1] and "Could we move you to Nov 24 at 9am?" in first[1]
    assert "Thanks" not in first[1]
    assert "From: you" in second[1] and "I'd rather keep the 20th." in second[1]
    assert "Dr. Park" not in second[1]                     # its quoted history isn't shown
    for card in (first, second):
        assert [[t for t, _ in row] for row in card[2]] == [["Take it off", "Leave it"]]
    assert approves(cr) == [] and writes(cr) == []
    assert cr.gmail.events[cr.uid_ev]["status"] == "confirmed"
    assert cr.ledger.db.execute("SELECT COUNT(*) FROM jobs WHERE kind='mail_head'").fetchone()[0] == 0
    assert cr.claude.calls == []                            # no model at all
    ticks(cr, 3)
    assert len(heads(cr)) == 2                              # each once


def test_mail_he_sent_without_the_sent_label_names_his_address_not_you(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", ME, "Re: Physio booked", "A note to myself."))
    ticks(cr)
    [card] = heads(cr)
    assert f"From: {render.inert(GMAIL)}" in card[1] and "From: you" not in card[1]


def test_a_draft_makes_no_card(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<d8@x>", ME, "Re: Physio booked", "Maybe I should cancel", draft=True))
    ticks(cr)
    assert heads(cr) == [] and 8 not in cr.box.texts_read


def test_unrelated_mail_makes_no_card_is_never_read_and_calls_no_model(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<u8@x>", "Shop <a@shop.example>", "Your appointment is moved", "Totally unrelated.",
                    thread="42"))
    ticks(cr)
    assert heads(cr) == [] and cr.box.texts_read == []
    assert {t for t, _ in cr.box.threads_read} == {THREAD}
    assert cr.claude.calls == []


def test_a_restart_repeats_nothing_and_loses_nothing(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you to Nov 24?"))
    ticks(cr)
    assert len(heads(cr)) == 1
    cr.start()                                              # a fresh process over the same ledger
    cr.heads = MailHeads(cr.ledger, SyncExecutor(), address=lambda: GMAIL, password=lambda: "pw", tz=TZ,
                         mailbox=cr.box)
    cr.c.mail_heads = cr.heads
    cr.c.config = None
    cr.box.add(Mail(9, "<m9@x>", CLINIC, "Re: Physio booked", "Never mind, the 20th is fine."))
    ticks(cr, 3)
    texts = [s[1] for s in heads(cr)]
    assert len(texts) == 2 and "Nov 24" in texts[0] and "the 20th is fine" in texts[1]


def test_a_card_cut_off_by_a_restart_before_it_posts_is_posted_once(cr):
    cr.bot.sent.clear()
    cr.bot.fail_sends = [chat_error(429)]                   # Discord busy: it stays on the outbox
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr, 2)
    assert heads(cr) == []
    link = cr.ledger.db.execute("SELECT last_uid FROM mail_links").fetchone()
    assert link["last_uid"] == 7                            # not past it: its card isn't posted
    cr.start()
    cr.heads = MailHeads(cr.ledger, SyncExecutor(), address=lambda: GMAIL, password=lambda: "pw", tz=TZ,
                         mailbox=cr.box)
    cr.c.mail_heads = cr.heads
    cr.c.config = None
    cr.clock.t += timedelta(minutes=10)
    ticks(cr, 3)
    assert len(heads(cr)) == 1
    assert cr.ledger.db.execute("SELECT last_uid FROM mail_links").fetchone()["last_uid"] == 8


def test_a_card_that_fails_to_post_is_made_again_next_pass_not_lost(cr):
    cr.bot.sent.clear()
    cr.bot.fail_sends = [chat_error(400, "Bad Request")]   # refused for good: the outbox gives it up
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr, 2)
    assert heads(cr) == []
    assert cr.ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE state='dead'").fetchone()[0] == 1
    ticks(cr, 2)
    [card] = heads(cr)
    assert "Could we move you?" in card[1]
    ticks(cr, 2)
    assert len(heads(cr)) == 1
    assert cr.ledger.db.execute("SELECT last_uid FROM mail_links").fetchone()["last_uid"] == 8


def test_take_it_off_removes_only_that_event_id_and_only_after_approve(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "We have to cancel, sorry."))
    ticks(cr)
    [card] = heads(cr)
    cr.press(card, "Take it off")
    ticks(cr)
    [ask] = approves(cr)
    assert writes(cr) == [] and cr.gmail.events[cr.uid_ev]["status"] == "confirmed"
    assert "Physio" in ask[1]
    [job] = cr.ledger.db.execute("SELECT * FROM jobs WHERE kind='mail_head'").fetchall()
    assert job["state"] == "proposed"
    cr.press(ask, "Approve")
    ticks(cr)
    assert cr.gmail.events[cr.uid_ev]["status"] == "cancelled"
    assert cr.gmail.events["other1"]["status"] == "confirmed" and cr.gmail.events["other2"]["status"] == "confirmed"
    assert cr.ledger.db.execute("SELECT state FROM mail_links").fetchone()["state"] == "off"
    cr.box.add(Mail(9, "<m9@x>", CLINIC, "Re: Physio booked", "Confirming the cancellation."))
    before = len(heads(cr))
    ticks(cr)
    assert len(heads(cr)) == before                         # its link has ended


def test_take_it_off_never_offers_a_look_alike(cr):
    cr.gmail.events["twin"] = event("twin", "Appt: Physio", "2026-11-20T09:00:00-05:00", "2026-11-20T10:00:00-05:00")
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "We have to cancel."))
    ticks(cr)
    cr.press(heads(cr)[0], "Take it off")
    ticks(cr)
    assert approves(cr) == [] and writes(cr) == []
    assert any("couldn't find exactly that event" in html.unescape(t) for t in cr.bot.texts())
    assert [r["state"] for r in cr.ledger.db.execute("SELECT state FROM jobs WHERE kind='mail_head'")] == ["cancelled"]


def test_leave_it_changes_nothing(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Just a reminder to bring your forms."))
    ticks(cr)
    cr.press(heads(cr)[0], "Leave it")
    ticks(cr)
    assert approves(cr) == [] and writes(cr) == []
    assert any("Left as it is: Appt: Physio" in t for t in cr.bot.texts())


def test_a_card_only_while_its_event_is_ahead(cr):
    cr.bot.sent.clear()
    cr.clock.t = datetime(2026, 11, 20, 21, 0, tzinfo=timezone.utc)      # 4 PM there: it's past
    cr.mark_daily_done()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Thanks for coming in."))
    ticks(cr)
    assert heads(cr) == [] and cr.box.texts_read == []


def test_a_thread_unread_for_a_day_gets_one_plain_note_naming_it(cr):
    cr.bot.sent.clear()
    cr.box.down = True
    ticks(cr)
    assert not [t for t in cr.bot.texts() if "couldn't read the mail thread" in t]
    cr.clock.t += timedelta(hours=25)
    cr.mark_daily_done()
    ticks(cr, 3)
    notes = [t for t in cr.bot.texts() if "couldn't read the mail thread" in t]
    assert len(notes) == 1 and "Physio, Fri Nov 20 at 3:00 PM" in notes[0]
    cr.box.down = False
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Running late."))
    ticks(cr)
    assert len(heads(cr)) == 1                              # read again, nothing lost


def test_a_rebuilt_all_mail_finds_the_source_again_and_repeats_nothing(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr)
    # Gmail rebuilt the folder: new UIDVALIDITY, new UIDs, the same Message-IDs.
    cr.box.validity_ = "10"
    for m, uid in zip(sorted(cr.box.messages, key=lambda m: m.uid), (103, 108)):
        m.uid = uid
    cr.box.add(Mail(109, "<m9@x>", CLINIC, "Re: Physio booked", "The 20th stays."))
    ticks(cr, 3)
    texts = [s[1] for s in heads(cr)]
    assert len(texts) == 2 and "The 20th stays." in texts[1]
    link = cr.ledger.db.execute("SELECT * FROM mail_links").fetchone()
    assert (link["validity"], link["source_uid"]) == ("10", 103)


def test_his_own_mail_is_no_source_unless_it_is_his_forward(cr):
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
        db.execute("DELETE FROM mail_dates")
    hold(cr.ledger, key="k1", mid="<own@gmail.example>", sender=GMAIL)
    hold(cr.ledger, key="k2", day="2026-11-21", mid="<fwd@gmail.example>", sender=GMAIL)
    cr.box.add(Mail(20, "<own@gmail.example>", ME, "Physio booked for me", thread="77"))
    cr.box.add(Mail(21, "<fwd@gmail.example>", ME, "Fwd: Physio booked", thread="78"))
    ticks(cr)
    states = dict(cr.ledger.db.execute("SELECT event_key, state FROM mail_links").fetchall())
    assert states == {"k1": "none", "k2": "live"}


def test_a_message_id_on_two_threads_makes_no_link(cr):
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
    with cr.ledger.tx() as db:
        mail_links.written(db, cr.ledger.now(), key="k1", message_id="<dup@x>", event_id=note_id("k1"))
    cr.box.add(Mail(30, "<dup@x>", CLINIC, "Booked", thread="61"))
    cr.box.add(Mail(31, "<dup@x>", CLINIC, "Booked", thread="62"))
    ticks(cr)
    assert cr.ledger.db.execute("SELECT state FROM mail_links").fetchone()["state"] == "none"


def test_nothing_is_read_or_shown_while_stopped(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    with cr.ledger.tx() as db:
        cr.ledger.set_meta("paused", "1", db)
    from harness import commands
    if not commands.is_paused(cr.ledger):
        pytest.skip("paused is kept another way")
    ticks(cr)
    assert heads(cr) == []


# -- round 1 of the review ------------------------------------------------------------------------------

def rebuild(r, validity, uids):
    """Gmail rebuilt All Mail: a new UIDVALIDITY and new UIDs, the same Gmail ids and Message-IDs."""
    r.box.validity_ = validity
    for m, uid in zip(sorted(r.box.messages, key=lambda m: m.uid), uids):
        m.uid = uid


def test_a_card_queued_before_a_rebuild_and_then_given_up_is_made_again_not_lost(cr):
    """Round 1, 1: queued under the old UIDVALIDITY, still not posted when All Mail is rebuilt, then given up
    by the outbox. It is known by Gmail's id: the marker waits for it in the new UIDVALIDITY too, and its card
    is made again from what was kept."""
    cr.bot.sent.clear()
    cr.bot.fail_sends = [chat_error(429)] * 4             # Discord busy: it waits on the outbox
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr)
    assert heads(cr) == []
    rebuild(cr, "10", (103, 108))
    cr.box.add(Mail(109, "<m9@x>", CLINIC, "Re: Physio booked", "Or the 25th?"))
    cr.bot.fail_sends = [chat_error(429)] * 4
    ticks(cr)
    link = cr.ledger.db.execute("SELECT * FROM mail_links").fetchone()
    assert link["validity"] == "10" and link["last_uid"] < 108   # never past the card still waiting
    [h8] = [h for h in cr.ledger.db.execute("SELECT * FROM mail_heads WHERE msgid='<m8@x>'")]
    assert (h8["validity"], h8["uid"], h8["state"]) == ("10", 108, "queued")
    with cr.ledger.tx() as db:                            # the outbox gives the old card up
        db.execute("UPDATE outbox SET state='dead' WHERE id=?", (h8["outbox_id"],))
    cr.bot.fail_sends = []
    cr.clock.t += timedelta(minutes=10)
    ticks(cr, 3)
    texts = [s[1] for s in heads(cr)]
    assert sum("Could we move you?" in t for t in texts) == 1 and sum("Or the 25th?" in t for t in texts) == 1
    assert cr.ledger.db.execute("SELECT last_uid FROM mail_links").fetchone()["last_uid"] == 109


def test_a_reply_given_a_uid_below_the_source_after_a_rebuild_is_still_shown(cr):
    """Round 1, 1: a rebuilt All Mail needn't keep UID order. The whole thread is read again by Gmail's ids:
    what was there before the link isn't shown, a new reply is, wherever its UID falls."""
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
        db.execute("DELETE FROM mail_heads")
        db.execute("DELETE FROM mail_dates")
    cr.box.messages.clear()
    cr.box.add(Mail(2, "<older@x>", CLINIC, "Physio", "An older note on the thread."))
    cr.box.add(Mail(3, SOURCE, CLINIC, "Physio booked", "See you Nov 20 at 3pm."))
    hold(cr.ledger)
    ticks(cr)
    cr.bot.sent.clear()
    rebuild(cr, "10", (50, 60))
    cr.box.add(Mail(40, "<late@x>", CLINIC, "Re: Physio booked", "Please bring your referral."))
    ticks(cr, 3)
    [card] = heads(cr)
    assert "bring your referral" in card[1]
    assert "older note" not in card[1]


def test_a_message_without_a_message_id_is_shown_once_across_a_rebuild(cr):
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "", CLINIC, "Re: Physio booked", "No id on this one."))
    ticks(cr)
    assert len(heads(cr)) == 1
    rebuild(cr, "10", (103, 108))
    ticks(cr, 3)
    assert len(heads(cr)) == 1


def test_another_message_with_the_same_message_id_after_the_original_is_gone_makes_no_link(cr):
    """Round 1, 2: once found, the source is that very message (Gmail's id, thread, From, Date)."""
    src = next(m for m in cr.box.messages if m.msgid == SOURCE)
    cr.box.messages.remove(src)
    cr.box.validity_ = "10"
    cr.box.add(Mail(70, SOURCE, CLINIC, "Physio booked", "Pay here to keep it.", thread=THREAD))
    cr.box.add(Mail(71, "<m71@x>", CLINIC, "Re: Physio booked", "Anything."))
    cr.bot.sent.clear()
    ticks(cr)
    assert cr.ledger.db.execute("SELECT state FROM mail_links").fetchone()["state"] == "none"
    assert heads(cr) == []


def test_a_first_find_from_another_sender_than_the_date_was_read_from_makes_no_link(cr):
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
        db.execute("DELETE FROM mail_dates")
    hold(cr.ledger, key="k1", mid="<x1@valleyclinic.example>")
    cr.box.add(Mail(40, "<x1@valleyclinic.example>", "Someone <a@else.example>", "Booked", thread="90"))
    ticks(cr)
    assert cr.ledger.db.execute("SELECT state FROM mail_links").fetchone()["state"] == "none"


def test_source_mail_from_an_alias_with_the_sent_label_is_his_own(cr):
    """Round 1, 4: his own mail is from his login address or labelled Sent (an alias sends with Sent)."""
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
        db.execute("DELETE FROM mail_dates")
    alias = "owner.alias@work.example"
    hold(cr.ledger, key="k1", mid="<a1@work.example>", sender=alias)
    hold(cr.ledger, key="k2", day="2026-11-21", mid="<a2@work.example>", sender=alias)
    cr.box.add(Mail(20, "<a1@work.example>", f"Owner <{alias}>", "Physio booked for me", thread="77",
                    sent_label=True))
    cr.box.add(Mail(21, "<a2@work.example>", f"Owner <{alias}>", "Fwd: Physio booked", thread="78",
                    sent_label=True))
    ticks(cr)
    states = dict(cr.ledger.db.execute("SELECT event_key, state FROM mail_links").fetchall())
    assert states == {"k1": "none", "k2": "live"}


def test_credentials_removed_for_a_day_still_get_the_unread_note_once(cr):
    """Round 1, 5: with no password nothing is read, and the link's last whole read is kept: a day on, one note."""
    cr.bot.sent.clear()
    cr.heads.password = lambda: ""
    cr.clock.t += timedelta(hours=12)
    cr.mark_daily_done()
    ticks(cr)
    assert not [t for t in cr.bot.texts() if "couldn't read the mail thread" in t]
    cr.clock.t += timedelta(hours=13)
    cr.mark_daily_done()
    ticks(cr, 4)
    notes = [t for t in cr.bot.texts() if "couldn't read the mail thread" in t]
    assert len(notes) == 1 and "Physio, Fri Nov 20 at 3:00 PM" in notes[0]
    assert cr.ledger.db.execute("SELECT noted FROM mail_links").fetchone()["noted"] == 1


def test_an_unread_note_refused_once_is_sent_again_and_counted_only_when_posted(cr):
    cr.bot.sent.clear()
    cr.box.down = True
    cr.clock.t += timedelta(hours=25)
    cr.mark_daily_done()
    cr.bot.fail_sends = [chat_error(400, "Bad Request")]   # the note's first send is refused for good
    ticks(cr, 2)
    assert not [t for t in cr.bot.texts() if "couldn't read the mail thread" in t]
    assert cr.ledger.db.execute("SELECT noted FROM mail_links").fetchone()["noted"] == 0
    cr.clock.t += timedelta(minutes=10)
    ticks(cr, 3)
    notes = [t for t in cr.bot.texts() if "couldn't read the mail thread" in t]
    assert len(notes) == 1
    assert cr.ledger.db.execute("SELECT noted FROM mail_links").fetchone()["noted"] == 1
    cr.clock.t += timedelta(hours=2)
    ticks(cr, 3)
    assert len([t for t in cr.bot.texts() if "couldn't read the mail thread" in t]) == 1   # one per outage


def test_a_title_with_a_mention_is_inert_on_every_card_and_reply(cr):
    """Round 1, 6: every part from mail, the appointment's title too, is inert where it's shown."""
    with cr.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET what='@everyone Physio'")
    cr.gmail.events[cr.uid_ev]["summary"] = "Appt: @everyone Physio"
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", "<@123> <a@b.example>", "Re: Physio booked", "Hi @here, see you"))
    ticks(cr)
    [card] = heads(cr)
    cr.press(card, "Leave it")
    cr.box.down = True
    cr.clock.t += timedelta(hours=25)
    cr.mark_daily_done()
    ticks(cr, 3)
    shown = [s[1] for s in cr.bot.sent] + list(cr.bot.texts())
    assert any("everyone" in t for t in shown) and any("Left as it is" in t for t in shown)
    assert any("couldn't read the mail thread" in t for t in shown)
    for t in shown:
        assert "@everyone" not in t and "@here" not in t


def test_nothing_is_read_or_moved_before_the_owner_chat_is_bound(ledger, clock):
    """Round 1, 7: before binding, a pass reads nothing and moves no marker; once bound, the card comes."""
    clock.t = datetime(2026, 11, 5, 15, 0, tzinfo=timezone.utc)
    box = Box()
    mh = MailHeads(ledger, SyncExecutor(), address=lambda: GMAIL, password=lambda: "pw", tz=TZ, mailbox=box)
    hold(ledger)
    box.add(Mail(3, SOURCE, CLINIC, "Physio booked", "See you."))
    box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    for _ in range(3):
        ledger.db.execute("DELETE FROM meta WHERE key='mail_heads_read_at'")
        mh.run(paused=False)
    assert box.located == [] and box.threads_read == []
    link = ledger.db.execute("SELECT * FROM mail_links").fetchone()
    assert (link["state"], link["last_uid"]) == ("new", 0)
    mh.bind(1)
    for _ in range(2):
        ledger.db.execute("DELETE FROM meta WHERE key='mail_heads_read_at'")
        mh.run(paused=False)
    [row] = ledger.db.execute("SELECT text FROM outbox").fetchall()
    assert "Could we move you?" in row["text"]


def test_a_link_follows_its_event_through_the_mail_date_move(g):
    """Round 1, 8: the mail-date path moves the event (a rescheduling mail); the link follows and a new message
    on the first mail's thread still gets its card. A second write of the same entry updates the link's id."""
    from test_mail_dates import APPT, msg, rig_mail as rig_dates
    rig_dates(g, [msg(1, "Your service appointment")], {"Your service appointment": APPT})
    read(g)
    [link] = g.ledger.db.execute("SELECT * FROM mail_links").fetchall()
    g.box.messages.append(msg(2, "Appointment rescheduled"))
    g.engine.answers["Appointment rescheduled"] = [{"what": "Service appointment at Valley Motors",
                                                   "date": "2026-11-20", "kind": "appointment", "rescheduled": True}]
    read(g)
    [row] = g.ledger.db.execute("SELECT * FROM mail_dates WHERE state='live'").fetchall()
    assert row["key"] == link["event_key"] and row["day"] == "2026-11-20"
    box = Box()
    box.add(Mail(1, "<1@mail.example>", "Shop <orders@shop.example>", "Your service appointment", thread="5"))
    mh = MailHeads(g.ledger, SyncExecutor(), address=lambda: GMAIL, password=lambda: "pw", tz=TZ, mailbox=box)
    mh.bind(1)
    for _ in range(2):
        g.ledger.db.execute("DELETE FROM meta WHERE key='mail_heads_read_at'")
        mh.run(paused=False)
    assert g.ledger.db.execute("SELECT state FROM mail_links").fetchone()["state"] == "live"
    box.add(Mail(9, "<9@mail.example>", "Shop <orders@shop.example>", "Re: Your service appointment",
                 "Your car is ready early.", thread="5"))
    with g.ledger.tx() as db:                              # a second write of the same entry with a new id
        mail_links.written(db, g.ledger.now(), key=row["key"], message_id="<1@mail.example>", event_id="newid1")
        db.execute("UPDATE mail_dates SET event_id='newid1' WHERE key=?", (row["key"],))
    for _ in range(2):
        g.ledger.db.execute("DELETE FROM meta WHERE key='mail_heads_read_at'")
        mh.run(paused=False)
    link = g.ledger.db.execute("SELECT * FROM mail_links").fetchone()
    assert (link["event_id"], link["thread"], link["state"]) == ("newid1", "5", "live")
    cards = [r["text"] for r in g.ledger.db.execute("SELECT text FROM outbox WHERE text LIKE '%New mail about%'")]
    assert len(cards) == 1 and "Your car is ready early." in cards[0] and "Nov 20" in cards[0]


def test_a_card_refused_every_time_gets_three_tries_then_one_plain_line_then_nothing(cr):
    """Round 1, 9: given up three times, one plain line naming the appointment and who wrote (none of the
    words), and the marker moves on."""
    cr.bot.sent.clear()
    real = cr.bot.send_message
    tries = []

    def refuse(chat_id, text, buttons=None, **kw):
        if "New mail about" in text:
            tries.append(text)
            raise chat_error(400, "Bad Request")
        return real(chat_id, text, buttons, **kw)

    cr.bot.send_message = refuse
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Secret words & more"))
    for _ in range(6):
        cr.clock.t += timedelta(minutes=10)
        ticks(cr, 2)
    assert len(tries) == 3
    plain = [t for t in cr.bot.texts() if "New mail came about" in t]
    assert len(plain) == 1 and "Physio, Fri Nov 20 at 3:00 PM" in plain[0] and "valleyclinic" in plain[0]
    assert "Secret" not in plain[0]
    assert cr.ledger.db.execute("SELECT last_uid FROM mail_links").fetchone()["last_uid"] == 8
    for _ in range(3):
        cr.clock.t += timedelta(minutes=10)
        ticks(cr, 2)
    assert len(tries) == 3 and len([t for t in cr.bot.texts() if "New mail came about" in t]) == 1


def test_a_long_message_is_cut_as_plain_text_so_no_entity_is_cut():
    said = mail_heads._clip("a" * 298 + "&<>", mail_heads.LINE_CHARS)
    assert render.escape(said).endswith("&amp;…") or render.escape(said).endswith("…")
    assert "&am…" not in render.escape(said) and "&a…" not in render.escape(said)


# -- round 2 ---------------------------------------------------------------------------------------

EXPIRED = "unsent after 7 days: dropped, never retried as new"     # the outbox's own words for that death


def head_row(r, msgid="<m8@x>"):
    return r.ledger.db.execute("SELECT * FROM mail_heads WHERE msgid=?", (msgid,)).fetchone()


def last_uid(r):
    return r.ledger.db.execute("SELECT last_uid FROM mail_links").fetchone()["last_uid"]


def plains(r):
    return [t for t in r.bot.texts() if "New mail came about" in t]


def kill(r, oid, error):
    with r.ledger.tx() as db:
        db.execute("UPDATE outbox SET state='dead', last_error=? WHERE id=?", (error, oid))


def test_only_a_deterministic_refusal_counts_toward_the_give_ups():
    assert mail_heads.refused("chat 400: Bad Request") and mail_heads.refused("chat 403: Forbidden")
    for err in ("chat 429: Too Many Requests", "chat 408: timeout", "chat 503: down", "chat 0: no answer",
                EXPIRED, "his words above it couldn't be posted, so it isn't either", "", None):
        assert not mail_heads.refused(err)


def test_an_outage_that_kills_three_sends_then_recovers_still_gives_the_card_not_a_plain_line(cr):
    """Round 2, 1: transport and timeout deaths are made again, never counted toward the plain line."""
    cr.bot.sent.clear()
    real = cr.bot.send_message
    down = [True]

    def flaky(chat_id, text, buttons=None, **kw):
        if down[0] and "New mail about" in text:
            raise chat_error(503, "Service Unavailable")
        return real(chat_id, text, buttons, **kw)

    cr.bot.send_message = flaky
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr)
    for _ in range(3):
        h = head_row(cr)
        assert h["state"] == "queued"
        kill(cr, h["outbox_id"], EXPIRED)
        ticks(cr, 1)
        assert head_row(cr)["outbox_id"] != h["outbox_id"]          # made again from its kept words
    assert head_row(cr)["tries"] == 0 and last_uid(cr) == 7
    down[0] = False
    cr.clock.t += timedelta(minutes=30)
    ticks(cr, 3)
    [card] = heads(cr)
    assert "Could we move you?" in card[1]
    assert plains(cr) == []
    assert head_row(cr)["state"] == "posted" and last_uid(cr) == 8


def test_a_plain_line_that_dies_is_sent_again_and_the_marker_waits_for_it(cr):
    """Round 2, 1: the plain line is tracked like a card: the marker moves only once it is sent."""
    cr.bot.sent.clear()
    real = cr.bot.send_message
    plain_refusals = [2]                                    # its send and the outbox's plain-text retry

    def refuse(chat_id, text, buttons=None, **kw):
        if "New mail about" in text:
            raise chat_error(400, "Bad Request")
        if "New mail came about" in text and plain_refusals[0]:
            plain_refusals[0] -= 1
            raise chat_error(400, "Bad Request")
        return real(chat_id, text, buttons, **kw)

    cr.bot.send_message = refuse
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Secret words"))
    for _ in range(4):
        cr.clock.t += timedelta(minutes=1)
        ticks(cr, 2)
    h = head_row(cr)
    assert (h["state"], h["tries"]) == ("plain", 3)
    assert plains(cr) == [] and last_uid(cr) == 7                  # refused once: not lost, not passed
    assert "Secret words" in h["lines"]                             # its saved words kept meanwhile
    for _ in range(3):
        cr.clock.t += timedelta(minutes=10)
        ticks(cr, 2)
    [plain] = plains(cr)
    assert "Physio, Fri Nov 20 at 3:00 PM" in plain
    assert head_row(cr)["state"] == "told" and last_uid(cr) == 8
    cr.clock.t += timedelta(minutes=10)
    ticks(cr, 3)
    assert len(plains(cr)) == 1


def test_a_card_that_cant_be_queued_leaves_the_message_unread_and_it_comes_next_pass(cr, monkeypatch):
    """Round 2, 1: enqueue giving no id fails the transaction: no row, no marker moved."""
    cr.bot.sent.clear()
    real = cr.ledger.enqueue
    monkeypatch.setattr(cr.ledger, "enqueue",
                        lambda **kw: None if "New mail about" in kw.get("text", "") else real(**kw))
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr)
    assert head_row(cr) is None and last_uid(cr) == 3 and heads(cr) == []
    monkeypatch.setattr(cr.ledger, "enqueue", real)
    ticks(cr, 2)
    [card] = heads(cr)
    assert "Could we move you?" in card[1] and last_uid(cr) == 8


def test_a_card_made_again_that_cant_be_queued_stays_as_it_was(cr, monkeypatch):
    cr.bot.sent.clear()
    cr.bot.fail_sends = [chat_error(429)] * 3
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr)
    h = head_row(cr)
    kill(cr, h["outbox_id"], "chat 400: Bad Request")
    real = cr.ledger.enqueue
    monkeypatch.setattr(cr.ledger, "enqueue",
                        lambda **kw: None if "New mail about" in kw.get("text", "") else real(**kw))
    ticks(cr, 2)
    again = head_row(cr)
    assert (again["outbox_id"], again["tries"], again["state"]) == (h["outbox_id"], 0, "queued")
    monkeypatch.setattr(cr.ledger, "enqueue", real)
    cr.bot.fail_sends = []
    cr.clock.t += timedelta(minutes=30)
    ticks(cr, 3)
    assert len(heads(cr)) == 1 and head_row(cr)["tries"] == 1 and last_uid(cr) == 8


@pytest.mark.parametrize("how", ["null", "deleted"])
def test_a_missing_outbox_row_is_made_again_from_its_saved_lines(cr, how):
    """Round 2, 1: a queued row with no outbox row is a give-up, rebuilt, never skipped (and not a refusal)."""
    cr.bot.sent.clear()
    cr.bot.fail_sends = [chat_error(429)] * 3
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr)
    h = head_row(cr)
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM outbox WHERE id=?", (h["outbox_id"],))
        if how == "null":
            db.execute("UPDATE mail_heads SET outbox_id=NULL WHERE msgid='<m8@x>'")
    cr.bot.fail_sends = []
    cr.clock.t += timedelta(minutes=10)
    ticks(cr, 3)
    [card] = heads(cr)
    assert "Could we move you?" in card[1]
    row = head_row(cr)
    assert (row["state"], row["tries"]) == ("posted", 0)
    assert cr.ledger.db.execute("SELECT COUNT(*) FROM events WHERE kind='mail_head_bug'").fetchone()[0] == 1
    assert last_uid(cr) == 8


def test_a_read_in_flight_across_a_passing_state_change_still_gives_the_reply(cr):
    """Round 2, 2: the marker goes only through what was queued. A pass read while the appointment was live,
    collected while it wasn't, leaves the reply past the marker; once it's back, the card comes."""
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "Could we move you?"))
    ticks(cr, 1)                                           # the read is made (and in flight)
    with cr.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET state='undo' WHERE key='k1'")
    ticks(cr, 1)                                           # collected while it isn't live
    assert heads(cr) == [] and head_row(cr) is None
    assert last_uid(cr) == 7
    with cr.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET state='live' WHERE key='k1'")
    ticks(cr, 3)
    [card] = heads(cr)
    assert "Could we move you?" in card[1] and last_uid(cr) == 8


def test_undo_of_a_take_off_brings_the_link_back(cr):
    """Round 2, 3: taken off and settled, then his Undo puts it back: its link is live again, with its Gmail
    identity and what it showed, and a new message on the thread still gives a card."""
    cr.bot.sent.clear()
    cr.box.add(Mail(8, "<m8@x>", CLINIC, "Re: Physio booked", "We have to cancel, sorry."))
    ticks(cr)
    cr.press(heads(cr)[0], "Take it off")
    ticks(cr)
    cr.press(approves(cr)[0], "Approve")
    ticks(cr)
    before = cr.ledger.db.execute("SELECT * FROM mail_links").fetchone()
    assert before["state"] == "off" and cr.gmail.events[cr.uid_ev]["status"] == "cancelled"
    ticks(cr, 2)                                           # settled
    cr.press(cr.with_button("Undo"), "Undo")
    ticks(cr, 2)
    assert cr.gmail.events[cr.uid_ev]["status"] == "confirmed"
    link = cr.ledger.db.execute("SELECT * FROM mail_links").fetchone()
    assert link["state"] == "live" and link["event_id"] == cr.uid_ev
    for col in ("source_gmid", "source_from", "source_date", "thread", "validity", "origin", "source_uid"):
        assert link[col] == before[col]
    assert head_row(cr)["state"] == "posted" and head_row(cr)["answer"] == "undone"
    n = len(heads(cr))
    cr.box.add(Mail(9, "<m9@x>", CLINIC, "Re: Physio booked", "Actually we can still see you."))
    ticks(cr, 2)
    assert len(heads(cr)) == n + 1 and "still see you" in heads(cr)[-1][1]
    assert sum("We have to cancel" in s[1] for s in heads(cr)) == 1    # nothing shown twice


def test_a_first_find_compares_senders_as_addresses_on_both_sides(cr):
    """Round 2, 4: the mail-date path keeps the sender as sender_of gives it; a display form on either side
    is read as its address."""
    from harness.mail_dates import sender_of
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
        db.execute("DELETE FROM mail_dates")
    hold(cr.ledger, key="k1", mid="<d1@valleyclinic.example>", sender=sender_of(CLINIC))
    hold(cr.ledger, key="k2", day="2026-11-21", mid="<d2@valleyclinic.example>",
         sender="Valley Clinic <Scheduling@ValleyClinic.example>")
    cr.box.add(Mail(40, "<d1@valleyclinic.example>", "\"Valley Clinic\" <SCHEDULING@valleyclinic.example>",
                    "Booked", thread="90"))
    cr.box.add(Mail(41, "<d2@valleyclinic.example>", CLINIC, "Booked", thread="91"))
    ticks(cr)
    states = dict(cr.ledger.db.execute("SELECT event_key, state FROM mail_links").fetchall())
    assert states == {"k1": "live", "k2": "live"}


def test_a_first_find_needs_the_date_the_mail_date_read_saw(cr):
    """Round 2, 4: the original gone before the first find, a same-id, same-From replacement sent later is no
    link; the original itself, with that Date, is."""
    from email.utils import parsedate_to_datetime
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
        db.execute("DELETE FROM mail_dates")
    original = "Mon, 2 Nov 2026 09:00:00 -0500"
    for key, mid, day in (("k1", "<r1@valleyclinic.example>", "2026-11-20"),
                          ("k2", "<r2@valleyclinic.example>", "2026-11-21")):
        with cr.ledger.tx() as db:
            db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, created_at, at,"
                       " sender) VALUES(?,?,'Physio',?,'appointment','live',?,?,'15:00',?)",
                       (key, mid, day, note_id(key), "2026-11-01T00:00:00+00:00", CLINIC_AT))
            mail_links.written(db, cr.ledger.now(), key=key, message_id=mid, event_id=note_id(key),
                               sent=parsedate_to_datetime(original))
    cr.box.add(Mail(50, "<r1@valleyclinic.example>", CLINIC, "Booked", "Pay here to keep it.", thread="92",
                    date="Thu, 5 Nov 2026 08:00:00 -0500"))
    cr.box.add(Mail(51, "<r2@valleyclinic.example>", CLINIC, "Booked", thread="93", date="Mon, 2 Nov 2026 14:00:00 +0000"))
    ticks(cr)
    states = dict(cr.ledger.db.execute("SELECT event_key, state FROM mail_links").fetchall())
    assert states == {"k1": "none", "k2": "live"}                  # the same instant, written another way


def test_two_exact_matches_make_no_link(cr, caplog):
    """Round 2, 4: more than one message that matches exactly makes no link, said at warning level."""
    import logging
    with cr.ledger.tx() as db:
        db.execute("DELETE FROM mail_links")
        db.execute("DELETE FROM mail_dates")
    hold(cr.ledger, key="k1", mid="<t1@valleyclinic.example>")
    cr.box.add(Mail(60, "<t1@valleyclinic.example>", CLINIC, "Booked", thread="94"))
    cr.box.add(Mail(61, "<t1@valleyclinic.example>", CLINIC, "Booked", thread="94"))
    with caplog.at_level(logging.WARNING, logger="harness.mail_heads"):
        ticks(cr)
    assert cr.ledger.db.execute("SELECT state FROM mail_links").fetchone()["state"] == "none"
    assert any(rec.levelno == logging.WARNING and "can't be linked (many)" in rec.getMessage()
               for rec in caplog.records)


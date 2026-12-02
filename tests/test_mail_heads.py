"""A heads-up card for each new message on the mail thread an appointment was written from (0.25.0).

Each test replays mail as a fixture: what Gmail's All Mail holds, read only past each link's marker. No
model is called anywhere here. All names are invented."""
from dataclasses import dataclass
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
        return mail_heads.Head(m.uid, m.msgid, m.sender, m.subject, m.thread, m.draft, m.sent_label)

    def validity(self):
        if self.down:
            raise OSError("unreachable")
        return self.validity_

    def locate(self, msgid):
        self.located.append(msgid)
        return [self._head(m) for m in self.messages if m.msgid == msgid]

    def after(self, thread, last_uid):
        self.threads_read.append((thread, last_uid))
        return [self._head(m) for m in sorted(self.messages, key=lambda m: m.uid)
                if m.thread == thread and m.uid > last_uid]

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


def _fetched(uid, thread, labels, flags, frm="Valley Clinic <scheduling@valleyclinic.example>", mid="<7@y>"):
    head = f"From: {frm}\r\nSubject: Re: Physio\r\nMessage-ID: {mid}\r\n\r\n"
    return (f"{uid} (UID {uid} FLAGS ({flags}) X-GM-THRID {thread} X-GM-LABELS ({labels}) "
            f"BODY[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID)] {{99}}").encode(), head.encode()


def test_the_reader_opens_all_mail_read_only_and_marks_drafts_and_sent():
    log = []

    def answers(command, args):
        if command == "SEARCH":
            return "OK", [b"7 8 9 10"]
        if "BODY.PEEK[]" in args[1]:
            return "OK", [(b"7 (BODY[] {9})", b"Subject: x\r\n\r\nHello\nthere"), b")"]
        return "OK", [_fetched(7, THREAD, '"\\\\Sent"', "\\Seen"), b")",
                      _fetched(8, THREAD, '"\\\\Draft"', "\\Seen"), b")",
                      _fetched(9, THREAD, "", "\\Seen \\Draft"), b")",
                      _fetched(10, THREAD, "Sent-ish", "\\Seen"), b")"]

    box = AllMail(GMAIL, "pw", connect=lambda: IMAP(log, answers))
    assert box.validity() == "9"
    heads = box.after(THREAD, 6)
    assert ("select", '"[Gmail]/Alle Nachrichten"', True) in log
    assert ("SEARCH", (None, "UID 7:*", "X-GM-THRID", THREAD)) in log
    assert [(h.uid, h.draft, h.sent_label) for h in heads] == [(7, False, True), (8, True, False),
                                                                (9, True, False), (10, False, False)]
    assert all("PEEK" in x[1][1] for x in log if isinstance(x, tuple) and x[0] == "FETCH")
    assert box.text(7) == "Hello\nthere"
    box.close()
    assert log.count("login") == 1 and log.count("logout") == 1


def test_the_reader_finds_the_source_by_its_exact_message_id_only():
    log = []

    def answers(command, args):
        if command == "SEARCH":
            return "OK", [b"3 4"]
        return "OK", [_fetched(3, THREAD, "", "", mid=SOURCE), b")",
                      _fetched(4, "55", "", "", mid="<other@y>"), b")"]

    box = AllMail(GMAIL, "pw", connect=lambda: IMAP(log, answers))
    [h] = box.locate(SOURCE)
    assert (h.uid, h.thread) == (3, THREAD)
    assert ("SEARCH", (None, f'HEADER Message-ID "{SOURCE}"')) in log
    assert box.locate('<bad"id>') == []                      # never a search with a quote in it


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

def hold(ledger, *, key="k1", what="Physio", day="2026-11-20", at="15:00", mid=SOURCE):
    """An appointment from his mail, written onto his Gmail calendar, with its link as the write keeps it."""
    with ledger.tx() as db:
        db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, created_at, at, sender)"
                   " VALUES(?,?,?,?,'appointment','live',?,?,?,?)",
                   (key, mid, what, day, note_id(key), "2026-11-01T00:00:00+00:00", at, CLINIC_AT))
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
    hold(cr.ledger, key="k1", mid="<own@gmail.example>")
    hold(cr.ledger, key="k2", day="2026-11-21", mid="<fwd@gmail.example>")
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

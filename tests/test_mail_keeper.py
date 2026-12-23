"""Which routine mail could be filed out of his inbox, watch only (mail_keeper.py), against a fake IMAP server
that speaks Gmail's labels over a real socket: the exact commands the keeper may send, every rule that would keep
mail in, what it records, the mark that leaves older mail out, the daily count and the replay; and that nothing
in it can change mail: the session is read-only, the module names no command that writes, and the option has no
value that files. All names are invented."""
import imaplib
import json
import logging
import pathlib
import queue
import re
import socket
import ssl
import threading
import time
from concurrent.futures import Future
from datetime import date, datetime, timezone

import pytest

from harness import mail_dates, mail_keeper, outward, report
from harness.mail_dates import Message
from harness.mail_judge import MailJudge, key_of
from harness.mail_keeper import CLASSES, RUN_EVERY, MailKeeper, Session, replay
from harness.outbox import Outbox
from harness.setup_web import SetupApp, render_page
from conftest import OWNER
from fake_imap import Mail, Server
from fakes import FakeBot, SyncExecutor
from test_discord_keeper import Rig as CainRig

ME, PASSWORD = "me@mail.example", "abcdefghijklmnop"
SRC = pathlib.Path(mail_keeper.__file__).parent
ALL = '"[Gmail]/All Mail"'
PLAIN = {"\\Inbox", "\\Important"}


class Later:
    """An executor whose work waits until go(): a look still out while something else happens."""
    def __init__(self):
        self.waiting = []

    def submit(self, fn, *args):
        fut = Future()
        self.waiting.append(lambda: fut.set_result(fn(*args)))
        return fut

    def go(self):
        self.waiting.pop(0)()


class Rig:
    def __init__(self, ledger, clock, mails, sent=(), mode="shadow", start=True):
        self.ledger, self.clock, self.mode, self.judge = ledger, clock, mode, True
        self.server = Server(mails, sent)
        self.st = self.server.state
        self.executor = SyncExecutor()
        self.keeper = self.make()
        with ledger.tx() as db:                    # the date reader has read this far
            ledger.set_meta("mail_validity", "7", db)
            ledger.set_meta("mail_last_uid", "50", db)
        if start and mode != "off":                # turned on while the inbox was empty: every mail here is new
            self.run()
            self.st.commands.clear()

    def make(self):
        """The keeper as the App builds it; a second call is a restart on the same records."""
        k = MailKeeper(self.ledger, self.executor, address=lambda: ME, password=lambda: PASSWORD,
                       mode_fn=lambda: self.mode, tz="America/New_York", judge_on=lambda: self.judge,
                       connect=self.connect)
        k.bind(OWNER)
        return k

    def connect(self, address=ME, password=PASSWORD):
        return imaplib.IMAP4("127.0.0.1", self.server.port)

    def judged(self, n, kind="promotion", outcome="file", mid=None):
        """The trial's call for the email with inbox number n, as mail_judge.py keeps it."""
        key = key_of(mid or f"<{n}@shop.example>")
        with self.ledger.tx() as db:
            db.execute("INSERT INTO mail_calls(key, outcome) VALUES(?,?)", (key, outcome))
            db.execute("INSERT INTO mail_pending(key, uid, validity, judged_at, kind, acted) VALUES(?,?,?,?,?,?)",
                       (key, n, "7", self.clock().isoformat(), kind, ""))
        return key

    def run(self, paused=False):
        self.clock.advance(seconds=RUN_EVERY.total_seconds())
        self.keeper.run(paused=paused)             # the look
        self.keeper.run(paused=paused)             # what it found, kept

    def digest(self):
        """This morning's digest reached him, as daily.deliver keeps it."""
        with self.ledger.tx() as db:
            self.ledger.set_meta("last_digest_at", self.clock().isoformat(), db)
            self.ledger.set_meta("last_digest_sent", "yes", db)

    def row(self, n):
        r = self.ledger.db.execute("SELECT * FROM mail_keeper WHERE key=?", (key_of(f"<{n}@shop.example>"),)).fetchone()
        return (r["state"], r["cls"], r["why"]) if r else None

    def said(self):
        return [(r["text"], json.loads(r["buttons_json"] or "[]")) for r in
                self.ledger.db.execute("SELECT text, buttons_json FROM outbox ORDER BY id")]


@pytest.fixture
def rig(ledger, clock):
    made = []

    def make(mails, sent=(), mode="shadow", start=True):
        made.append(Rig(ledger, clock, mails, sent, mode, start))
        return made[-1]
    yield make
    for r in made:
        assert r.st.violations == [], r.st.violations      # every test: nothing outside the allowlist was sent
        assert all(m.labels == m.first for m in r.st.mails)                    # and no email's labels changed
        r.server.close()


# -- what it reads, command by command, and what it keeps -------------------------------------------

def test_a_look_reads_only_and_records_what_it_would_file(rig):
    r = rig([Mail(1)])
    r.judged(1)
    r.run()
    kept = dict(r.ledger.db.execute("SELECT * FROM mail_keeper").fetchone())
    assert (kept["state"], kept["cls"], kept["why"], kept["msgid"], kept["day"]) == (
        "would", "Promotions", "", "1001", "2026-10-21")
    assert set(kept) == {"key", "cls", "state", "why", "msgid", "day", "at"}   # no sender, subject or text
    # The exact stream. (imaplib asks CAPABILITY by itself: allowed, left out here.)
    assert [re.sub(r'^LIST .*', "LIST", c) for c in r.st.commands if c != "CAPABILITY"] == [
        "LOGIN", "EXAMINE INBOX", "LIST", "EXAMINE INBOX", "UID FETCH 1 " + mail_keeper.MARKS,
        "UID FETCH 1 " + mail_keeper.HEAD,
        "EXAMINE " + ALL, "UID SEARCH X-GM-MSGID 1001", "UID FETCH 501 " + mail_keeper.MARKS,
        'UID SEARCH X-GM-THRID 2001 X-GM-RAW "in:sent"',
        'UID SEARCH X-GM-RAW "in:sent newer_than:180d {to:\\"deals@shop.example\\" cc:\\"deals@shop.example\\" '
        'bcc:\\"deals@shop.example\\" \\"deals@shop.example\\"}"', "LOGOUT"]
    assert r.keeper.status() == {"mode": "shadow", "stuck": "", "today": {"would": 1}}
    looked = len(r.st.stream("FETCH", "SEARCH"))
    r.run()
    assert len(r.st.stream("FETCH", "SEARCH")) == looked                       # an email is looked at once


def test_the_trial_and_the_keeper_together_from_nothing(rig, ledger, clock):
    """Both real halves: the trial judges an email and the keeper records it by that call."""
    r = rig([Mail(1), Mail(2)])

    class Box:
        def __call__(self, a, p):
            return self

        def read(self, last_uid, validity, since):
            sent = datetime(2026, 10, 20, 12, tzinfo=timezone.utc)
            return "7", 0, [Message(n, f"<{n}@shop.example>", "Example Store <deals@shop.example>", "s", sent, "x")
                            for n in (1, 2)]

        def flags(self, uids):
            return {u: frozenset() for u in uids}

        def text_for(self, m):
            return m.text

        def close(self):
            pass

    class Engine:
        def complete(self, *, system, user, schema):
            from harness.engines import EngineResult
            kind = "promotion" if not getattr(self, "asked", 0) else "money"
            self.asked = 1
            return EngineResult("ok", {"outcome": "file", "kind": kind, "sure": True}, "claude", "m", 1, 1, 0.01)

    judge = MailJudge(ledger, SyncExecutor(), address=lambda: ME, password=lambda: PASSWORD,
                      engine_fn=Engine, on_fn=lambda: True, tz="America/New_York", mailbox=Box(),
                      sleep=lambda s: None, monotonic=lambda: 0.0)
    clock.advance(minutes=20)
    judge.run(paused=False)
    judge.run(paused=False)
    r.run()
    assert r.row(1) == ("would", "Promotions", "") and r.row(2) == ("stays", "", "trial")   # money mail is never filed


# -- when a rule can't decide, the mail would stay -----------------------------------------------

@pytest.mark.parametrize("why, mail, sent, call", [
    ("person", Mail(1, bulk=False), (), {}),                                   # no bulk header: a person's mail
    ("calendar", Mail(1, calendar=True), (), {}),
    ("calendar", Mail(1, ics=True), (), {}),                                   # an invitation as a file
    ("thread", Mail(1), [{"thrid": 2001, "days": 400}], {}),                  # a thread he wrote in, however old
    ("wrote", Mail(1), [{"names": "to: deals@shop.example", "days": 50}], {}),
    ("wrote", Mail(1), [{"names": "to: ana@people.example cc: deals@shop.example", "days": 50}], {}),   # only copied
    ("wrote", Mail(1), [{"names": "bcc: deals@shop.example", "days": 50}], {}),
    ("wrote", Mail(1), [{"names": "From: deals@shop.example, sent on to a friend", "days": 50}], {}),
    ("wrote", Mail(1), [{"names": "from: me@work.example to: deals@shop.example", "days": 3}], {}),   # his other address
    ("own", Mail(1, sender=ME), (), {}),
    ("mismatch", Mail(1), (), {"mid": "<another@shop.example>"}),             # not the email the trial judged
    ("moved", Mail(1, labels=("\\Important",)), (), {}),                       # in All Mail, out of the inbox
    ("trial", Mail(1), (), {"kind": "health"}),                               # a kind that is never filed
    ("trial", Mail(1), (), {"kind": "platform_social"}),
    ("trial", Mail(1), (), {"outcome": "needs_you"}),
    ("trial", Mail(1), (), {"outcome": "leave"}),                             # unsure is kept as leave
    (None, Mail(60), (), {}),                                                 # ahead of the date reader's cursor
])
def test_when_a_rule_cannot_decide_the_mail_would_stay(rig, why, mail, sent, call):
    r = rig([mail], sent)
    if why == "moved":
        r.st.inbox_sees_all = True                 # still listed by the inbox as the look begins
    key = r.judged(mail.inbox_uid, **call)
    r.run()
    got = r.ledger.db.execute("SELECT state, why FROM mail_keeper WHERE key=?", (key,)).fetchone()
    assert (tuple(got) if got else None) == (("stays", why) if why else None)
    assert not [c for c in r.st.stream("SEARCH") if "FROM" in c or " OR " in c]   # no infix OR, which isn't IMAP


@pytest.mark.parametrize("part, sent, why", [
    ('raw "in:sent"', {"thrid": 2001, "days": 400}, "thread"),
    ("newer_than", {"names": "to: deals@shop.example", "days": 5}, "wrote"),
    ("x-gm-msgid", {"names": "to: deals@shop.example", "days": 5}, "wrote")])
def test_a_search_answered_with_nothing_at_all_is_not_none_found(rig, part, sent, why):
    """Round 1: OK with no SEARCH line. Read as none found, mail from someone he wrote to would be filed."""
    r = rig([Mail(1)], [sent])
    r.judged(1)
    r.st.no_search = part
    r.run()
    assert r.row(1) is None                        # no answer: looked at again
    r.st.no_search = ""
    r.run()
    assert r.row(1) == ("stays", "", why)


TEXT = '("TEXT" "PLAIN" NIL NIL NIL "7BIT" 10 1)'


@pytest.mark.parametrize("shape, why", [
    ("NIL", "calendar"), ("()", "calendar"), ('""', "calendar"), ("(NIL NIL)", "calendar"),
    ('("TEXT")', "calendar"), (f"({TEXT}{TEXT})", "calendar"),                 # no subtype
    (f'({TEXT}() "MIXED")', "calendar"), (f'({TEXT}("APPLICATION" NIL) "MIXED")', "calendar"),
    (f'({TEXT}("TEXT" ODD NIL NIL NIL "7BIT" 10 1) "MIXED")', "calendar"),
    # Round 2: an email inside an email, whole or not, and any part that could hold an invitation unseen
    (f'({TEXT}("MESSAGE" "RFC822" NIL NIL NIL "7BIT" 10) "MIXED")', "calendar"),
    (f'({TEXT}("MESSAGE" "RFC822" NIL NIL NIL "7BIT" 10 (NIL "s" NIL NIL NIL NIL NIL NIL NIL NIL) {TEXT} 9) "MIXED")',
     "calendar"),
    (f'({TEXT}("APPLICATION" "MS-TNEF" NIL NIL NIL "BASE64" 10) "MIXED")', "calendar"),
    (f'({TEXT}("TEXT" "X-VCALENDAR" NIL NIL NIL "7BIT" 10 1) "MIXED")', "calendar"),
    (f'({TEXT}("APPLICATION" "PDF" ("NAME" "visit.ics") NIL NIL "BASE64" 10) "MIXED")', "calendar"),
    ('("TEXT" "PLAIN" ("NAME" "=?UTF-8?B?dmlzaXQuaWNz?=") NIL NIL "7BIT" 10 1)', "calendar"),
    (f'({TEXT}("IMAGE" "PNG" NIL NIL NIL "BASE64" 10)("APPLICATION" "PDF" NIL NIL NIL "BASE64" 10) "MIXED")', ""),
    (f'({TEXT}(("TEXT" "CALENDAR" NIL NIL NIL "7BIT" 10 1) "ALTERNATIVE") "MIXED")', "calendar"),
    (f'({TEXT}("application" "ics" NIL NIL NIL "BASE64" 10) "MIXED")', "calendar"),
    (TEXT, ""), (f'({TEXT}{TEXT} "ALTERNATIVE" ("BOUNDARY" "x)(") NIL NIL)', ""),
    # Round 3: the whole shape of every part comes first, then its type
    ('("IMAGE" ("PNG") NIL NIL NIL "BASE64" 10)', "calendar"), ('("IMAGE" NIL NIL NIL NIL "BASE64" 10)', "calendar"),
    ('("IMAGE" "" NIL NIL NIL "BASE64" 10)', "calendar"), ('("IMAGE" "PNG" "x" NIL NIL "BASE64" 10)', "calendar"),
    ('("IMAGE" "PNG" ("NAME") NIL NIL "BASE64" 10)', "calendar"),
    ('("IMAGE" "PNG" ("NAME" ("x")) NIL NIL "BASE64" 10)', "calendar"),
    ('("IMAGE" "PNG" NIL ("x") NIL "BASE64" 10)', "calendar"), ('("IMAGE" "PNG" NIL NIL 5 "BASE64" 10)', "calendar"),
    ('("IMAGE" "PNG" NIL NIL NIL NIL 10)', "calendar"), ('("IMAGE" "PNG" NIL NIL NIL "BASE64" NIL)', "calendar"),
    ('("IMAGE" "PNG" NIL NIL NIL "BASE64" "10")', "calendar"), ('("IMAGE" "PNG" NIL NIL NIL "BASE64")', "calendar"),
    ('("IMAGE" "PNG" NIL NIL NIL "BASE64" 10 NIL "INLINE")', "calendar"),
    ('("IMAGE" "PNG" NIL NIL NIL "BASE64" 10 NIL NIL NIL NIL NIL)', "calendar"),
    ('("TEXT" "PLAIN" NIL NIL NIL "7BIT" 10)', "calendar"), ('("TEXT" "PLAIN" NIL NIL NIL "7BIT" 10 NIL)', "calendar"),
    (f'({TEXT} 5)', "calendar"), (f'({TEXT} "MIXED" "x")', "calendar"), (f'({TEXT} "MIXED" NIL {TEXT})', "calendar"),
    ('(("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 10 1 NIL NIL NIL)("IMAGE" "PNG" ("NAME" "a.png") "<a@x>" '
     '"a.png" "BASE64" 10 NIL ("INLINE" ("FILENAME" "a.png")) ("EN" "FR") "x") "MIXED" ("BOUNDARY" "x") NIL NIL)', ""),
])
def test_a_structure_that_is_missing_or_odd_never_means_no_invitation(rig, shape, why):
    m = Mail(1)
    m.shape = shape
    r = rig([m])
    r.judged(1)
    r.run()
    assert r.row(1) == (("stays", "", why) if why else ("would", "Promotions", ""))


@pytest.mark.parametrize("odd", ["head", "none", "all", "drop"])
def test_an_email_gmail_answers_about_in_part_is_not_written_down_as_gone(rig, odd):
    r = rig([Mail(1)])
    r.judged(1)
    r.st.odd = {1: odd}
    r.run()
    assert r.row(1) is None                        # still in the inbox: tried again
    r.st.odd = {}
    r.run()
    assert r.row(1) == ("would", "Promotions", "") and not r.ledger.get_meta("mail_keeper_tries")


def test_an_all_mail_copy_gmail_names_but_does_not_give_is_not_written_down_as_moved(rig, monkeypatch):
    r = rig([Mail(1)])
    r.judged(1)
    real = Session.fetch
    monkeypatch.setattr(Session, "fetch", lambda s, uid: None if uid == 501 else real(s, uid))
    r.run()
    assert r.row(1) is None


def test_emails_that_never_get_a_whole_answer_hold_up_no_others_and_are_left_alone(rig):
    """Round 2: more of them than one pass takes, all older than the good ones. (A lost line: test_a_lost_line_...)"""
    bad, n, odd = range(1, 24), mail_keeper.MAX_TRIES, "head"
    r = rig([Mail(i) for i in range(1, 27)])
    r.st.odd = {i: odd for i in bad}
    for i in [*bad, 24, 25]:
        r.judged(i)
    for _ in range(3):
        r.run()
    assert r.row(24) == r.row(25) == ("would", "Promotions", "") and r.row(1) is None
    for _ in range(2 * n + 2):
        r.run()
    assert all(r.row(i) == ("stays", "", "unclear") for i in bad) and not r.ledger.get_meta("mail_keeper_tries")
    r.st.commands.clear()
    r.run()
    assert not r.st.stream("FETCH")                # left alone for good
    r.judged(26)
    r.run()
    assert r.row(26) == ("would", "Promotions", "")


def test_an_email_tried_before_is_reached_however_many_new_ones_come(rig, monkeypatch):
    """Round 3: with a full pass of new ones each time, one tried before was never looked at again."""
    monkeypatch.setattr(mail_keeper, "MAX_PER_PASS", 7)
    r = rig([Mail(i) for i in range(1, 30)])
    r.st.odd = {1: "head"}
    for i in range(1, 8):
        r.judged(i)
    r.run()
    r.st.odd = {}
    for i in range(8, 15):
        r.judged(i)
    assert r.row(1) is None and r.row(7)
    r.st.commands.clear()
    r.run()
    assert r.row(1) == ("would", "Promotions", "") and r.row(13) and r.row(14) is None
    assert sum(c.startswith("EXAMINE INBOX") for c in r.st.commands) == 1 + 7  # still no more than a pass holds


def test_nothing_from_one_emails_failed_search_is_read_as_the_next_ones(rig, monkeypatch):
    """An empty result line, then a refusal, for the first email; then no result line for the second."""
    r = rig([Mail(1), Mail(2)], [{"names": "to: deals@shop.example", "days": 5}])
    r.judged(1), r.judged(2)
    real, n = imaplib.IMAP4.uid, []

    def uid(self, command, *args):
        if command == "SEARCH" and "newer_than" in args[0]:
            n.append(1)
            if len(n) == 1:
                self.untagged_responses["SEARCH"] = [b""]
                return "NO", [b"no"]
            return self._untagged_response("OK", [b"done"], "SEARCH")
        return real(self, command, *args)
    monkeypatch.setattr(imaplib.IMAP4, "uid", uid)
    r.run()
    assert len(n) == 2 and r.row(1) is None and r.row(2) is None


def test_words_of_a_structure_sent_as_literals_are_read_and_a_cut_one_is_not_whole():
    text = b'1 (UID 1 BODYSTRUCTURE ({4} {5} NIL NIL NIL "7BIT" 10 1) BODY[HEADER.FIELDS (DATE)] {2}'
    assert mail_keeper._shape(text, [(b"", b"TEXT"), (b"", b"plain"), (b"", b"\r\n")]) == [b"TEXT", b"PLAIN", b"7BIT"]
    assert mail_keeper._shape(text, [(b"", b"TEXT")]) is None
    assert mail_keeper._shape(b'1 (UID 1 BODYSTRUCTURE (("TEXT" "PLAIN" NIL NIL NIL "7BIT" 10 1) "MIXED"', []) is None
    deep = "BODYSTRUCTURE " + "(" * 3000 + TEXT + ' "MIXED")' * 3000             # its sender chose the nesting
    assert mail_keeper._shape(deep.encode(), []) is None


def test_mail_gone_from_the_inbox_would_stay(rig):
    r = rig([Mail(1, labels=("\\Important",))])
    r.judged(1)
    r.run()
    assert r.row(1) == ("stays", "", "gone")


def test_a_sender_he_wrote_to_long_ago_no_longer_holds_mail(rig):
    r = rig([Mail(1)], [{"names": "to: deals@shop.example", "days": 200}])    # more than 180 days back
    r.judged(1)
    r.run()
    assert r.row(1) == ("would", "Promotions", "")


def test_no_call_means_nothing_is_looked_at(rig):
    r = rig([Mail(1)])
    r.run()
    assert not r.st.stream("FETCH") and r.row(1) is None


@pytest.mark.parametrize("fault", ["search", "half", "down"])
def test_an_answer_gmail_does_not_give_whole_records_nothing(rig, ledger, fault):
    """A refused search, half a record, or no connection: no row, and the email is looked at again."""
    r = rig([Mail(1)])
    r.judged(1)
    if fault == "search":
        r.st.search_refused = True
    elif fault == "half":
        r.st.bare = "only"
    else:
        r.keeper.connect = lambda a, p: (_ for _ in ()).throw(OSError("down"))
    r.run()
    assert r.row(1) is None
    assert json.loads(ledger.db.execute("SELECT detail FROM events WHERE kind='mail_kept' ORDER BY id DESC")
                      .fetchone()["detail"])["error"]
    r.st.search_refused, r.st.bare, r.keeper.connect = False, "", r.connect
    r.run()
    assert r.row(1) == ("would", "Promotions", "")


def test_records_nobody_asked_for_and_ids_inside_file_names_are_not_read_as_the_email(rig):
    """Each FETCH answer is read record by record and bound to the UID asked for."""
    r = rig([Mail(1)])
    r.st.noise, r.st.bare = True, "first"          # another email's record, and a bare flag update, come first
    r.judged(1)
    r.run()
    kept = r.ledger.db.execute("SELECT * FROM mail_keeper").fetchone()
    assert (kept["state"], kept["msgid"]) == ("would", "1001")


def test_all_mail_is_found_by_its_mark_not_its_name(rig):
    r = rig([Mail(1), Mail(2)])
    r.st.all = ['"[Gmail]/Todos"']
    r.judged(1)
    r.run()
    assert r.row(1) == ("would", "Promotions", "") and 'EXAMINE "[Gmail]/Todos"' in r.st.commands
    r.st.all = ['"[Gmail]/Todos"', '"[Gmail]/Other"']                          # two: it can't tell, so nothing
    r.judged(2)
    r.run()
    assert r.row(2) is None


# -- off, the option's values, pause, the mark ----------------------------------------------------

def test_off_does_nothing_and_any_other_value_is_off(rig, tmp_path):
    r = rig([Mail(1)], mode="off")
    r.judged(1)
    r.run()
    assert r.st.commands == [] and r.row(1) is None
    for text, want in (('{"mail_keeper": "shadow"}', "shadow"), ('{"mail_keeper": "off"}', "off"),
                       ('{"mail_keeper": "on"}', "off"),                       # no value files mail in this build
                       ('{"mail_keeper": true}', "off"), ('{"mail_keeper": "SHADOW"}', "off"), ("{}", "off"),
                       ("x", "off")):
        (tmp_path / "options.json").write_text(text)
        assert mail_keeper.mode(str(tmp_path)) == want
    assert mail_keeper.mode(str(tmp_path / "none")) == "off" and mail_keeper.MODES == ("off", "shadow")
    r.mode = "on"                                  # and a value handed in some other way is off as well
    r.run()
    assert r.st.commands == [] and r.keeper.status()["mode"] == "off"
    config = (SRC.parents[1] / "config.yaml").read_text(encoding="utf-8")
    assert "mail_keeper: list(off|shadow)?" in config and '  mail_keeper: "off"\n' in config


def test_with_the_mail_trial_off_the_keeper_is_off(rig):
    r = rig([Mail(1)])
    r.judged(1)
    r.judge = False
    r.run()
    assert r.st.commands == [] and r.row(1) is None and r.keeper.status()["mode"] == "off"


def test_paused_it_reads_nothing(rig):
    r = rig([Mail(1)])
    r.judged(1)
    r.run(paused=True)
    assert r.st.commands == [] and r.row(1) is None
    r.run()
    assert r.row(1) == ("would", "Promotions", "")


def test_only_mail_that_comes_after_shadow_is_turned_on_is_looked_at(rig):
    r = rig([Mail(1), Mail(2), Mail(3)], start=False)
    r.st.next = 3                                  # 1 and 2 are in the inbox when it is turned on
    r.judged(1), r.judged(2)
    r.run()
    assert r.row(1) is None and not r.st.stream("FETCH")
    assert json.loads(r.ledger.get_meta("mail_keeper_since")) == {"validity": "7", "uid": 2}
    r.st.next = 4
    r.judged(3)
    r.run(), r.run()
    assert r.row(3) == ("would", "Promotions", "") and r.row(1) is None and r.row(2) is None
    r.keeper = r.make()                            # the mark outlasts a restart
    r.run()
    assert r.row(1) is None
    r.mode = "off"                                 # off, then shadow: the mark is taken again, from the mail there then
    r.run()
    r.mode = "shadow"
    r.run(), r.run()
    assert r.row(1) is None and json.loads(r.ledger.get_meta("mail_keeper_since"))["uid"] == 3


def test_a_look_from_before_it_was_turned_off_sets_no_mark_and_keeps_no_row(rig):
    """Review: a read still out when the option changes belongs to before. Its answer is dropped."""
    r = rig([Mail(1), Mail(2)], start=False)
    r.executor = Later()
    r.keeper = r.make()
    r.st.next = 2
    r.clock.advance(minutes=15)
    r.keeper.run(paused=False)
    r.executor.go()                                # the look, with only mail 1 there; not collected yet
    r.st.next = 3                                  # mail 2 arrives
    r.mode = "off"
    r.keeper.run(paused=False)
    r.mode = "shadow"                              # turned on again, with mail 2 already in the inbox
    r.keeper.run(paused=False)
    assert not r.ledger.get_meta("mail_keeper_since")                          # the old look's mark was not taken
    r.clock.advance(minutes=15)
    r.keeper.run(paused=False)
    r.executor.go()
    r.keeper.run(paused=False)
    assert json.loads(r.ledger.get_meta("mail_keeper_since")) == {"validity": "7", "uid": 2}
    r.judged(2)
    r.clock.advance(minutes=15)
    r.keeper.run(paused=False)
    r.executor.go()
    r.keeper.run(paused=False)
    assert r.row(2) is None


def test_no_mark_is_set_from_half_an_answer(rig, ledger):
    """Round 1: with UIDVALIDITY alone the mark was -1, and all his old mail came after it."""
    r = rig([Mail(1)], start=False)
    r.st.no_next = True
    r.judged(1)
    r.run(), r.run()
    assert not ledger.get_meta("mail_keeper_since") and r.row(1) is None
    for bad in ({"validity": "7"}, {"validity": "7", "uid": -1}, {"validity": "7", "uid": "0"}):
        with ledger.tx() as db:
            ledger.set_meta("mail_keeper_since", json.dumps(bad), db)
        r.run()
        assert r.row(1) is None                    # and one like that is never gone by
    r.st.no_next, r.st.next = False, 2
    r.run()
    assert json.loads(ledger.get_meta("mail_keeper_since")) == {"validity": "7", "uid": 1} and r.row(1) is None


def test_off_and_on_again_marks_at_once_so_only_mail_from_while_it_was_off_is_left_out(rig):
    r = rig([Mail(1), Mail(2)])
    r.st.next = 2                                  # mail 1 comes while it is off
    r.mode = "off"
    r.keeper.run(paused=False)
    r.mode = "shadow"
    r.keeper.run(paused=False), r.keeper.run(paused=False)     # the next ticks, well inside the 15 minutes
    r.st.next = 3
    r.judged(1), r.judged(2)
    r.run()
    assert r.row(1) is None and r.row(2) == ("would", "Promotions", "")


def test_a_rebuilt_mailbox_is_marked_again(rig):
    r = rig([Mail(1)])
    r.judged(1)
    r.st.validity, r.st.next = "8", 2
    r.run(), r.run()
    assert r.row(1) is None and not r.st.stream("FETCH")
    assert json.loads(r.ledger.get_meta("mail_keeper_since")) == {"validity": "8", "uid": 1}


@pytest.mark.parametrize("box, opening", [("INBOX", 2), ("INBOX", 3), (ALL, 2)])
def test_a_mailbox_rebuilt_during_a_look_ends_it_with_nothing_kept(rig, box, opening):
    """Round 3: opened again for each email, and an old number then read as gone. (Email 2 isn't there.)"""
    r = rig([Mail(1), Mail(3)])
    r.judged(1), r.judged(2), r.judged(3)
    r.st.next, r.st.odd, r.st.rebuilt = 4, {1: "head"} if box == "INBOX" else {}, {box: opening}
    mark = r.ledger.get_meta("mail_keeper_since")
    r.run()
    assert [r.row(i) for i in (1, 2, 3)] == [None] * 3 and not r.ledger.get_meta("mail_keeper_tries")
    assert r.ledger.get_meta("mail_keeper_since") == mark
    r.run()                                        # the next look starts from the mailbox as it now is
    if box == "INBOX":
        assert json.loads(r.ledger.get_meta("mail_keeper_since")) == {"validity": "8", "uid": 3} and r.row(2) is None
    else:
        assert r.row(1) == r.row(3) == ("would", "Promotions", "")


# -- the daily line -------------------------------------------------------------------------------

def test_the_daily_line_is_a_plain_count_with_no_buttons(rig):
    r = rig([Mail(n) for n in (1, 2, 3, 4)])
    r.judged(1), r.judged(2), r.judged(3, kind="receipt"), r.judged(4)
    r.st.of(4).head = r.st.of(4).head.replace(b"List-Unsubscribe: <https://shop.example/u>\r\n", b"")   # a person's
    r.run()
    r.digest()
    r.keeper.daily_line()
    assert r.said() == []                          # today's count comes tomorrow
    r.clock.advance(days=1)
    r.keeper.daily_line()
    assert r.said() == []                          # yesterday's digest is not today's
    r.digest()
    r.keeper.daily_line()
    r.keeper.daily_line()                          # once a day
    assert r.said() == [("Would have filed 3 yesterday (Promotions 2, Receipts 1).", [])]
    r.clock.advance(days=1)
    r.digest()
    r.keeper.daily_line()
    assert len(r.said()) == 1                      # a day with nothing has no line


def test_the_status_counts_every_judged_email_that_stays_not_only_routine_mail(rig):
    r = rig([Mail(n) for n in range(1, 31)])
    r.judged(1)
    for n in range(2, 31):                         # more than one pass looks at in Gmail
        r.judged(n, kind="personal", outcome="leave")
    r.run()
    assert r.keeper.status()["today"] == {"would": 1, "stays": 29}
    assert len(r.st.stream("FETCH")) == 3          # Gmail was asked about the one the trial would file


def test_a_day_is_counted_only_after_a_digest_that_was_sent(rig):
    r = rig([Mail(1)])
    r.judged(1)
    r.run()
    r.clock.advance(days=1)
    for key, value in (("digest_held_at", r.clock().isoformat()), ("last_digest_sent", "no")):
        r.digest()
        r.ledger.set_meta(key, value)              # held for Cain's message, or kept silent
        r.keeper.daily_line()
        assert not r.ledger.get_meta("mail_keeper_line") and r.said() == []
        r.ledger.set_meta("digest_held_at", "")


def test_no_daily_line_while_it_is_off(rig):
    r = rig([Mail(1)])
    r.judged(1)
    r.run()
    r.clock.advance(days=1)
    r.digest()
    r.mode = "off"
    r.keeper.daily_line()
    assert r.said() == []
    r.mode = "shadow"
    r.keeper.daily_line()
    assert len(r.said()) == 1


# -- when it can't look --------------------------------------------------------------------------

@pytest.mark.parametrize("fault, why", [("all mail", "Gmail isn't showing it All Mail"), ("down", "couldn't reach Gmail"),
                                        ("search", "Gmail isn't answering its searches"), ("bug", "unexpected problem")])
def test_looks_that_do_not_go_through_are_said_on_the_page_and_in_one_digest_and_never_sent(rig, ledger, fault, why):
    r = rig([Mail(n) for n in range(1, 4)])
    r.judged(1)
    r.run()
    assert r.row(1)[0] == "would" and r.keeper.status()["stuck"] == ""
    r.judged(2)
    if fault == "all mail":
        r.st.all = []
    elif fault == "search":                        # round 2 of 296, point 1: each refusal spent a try, then cleared it
        r.st.search_refused = True
    elif fault == "down":
        r.keeper.connect = lambda a, p: (_ for _ in ()).throw(OSError("down"))
    else:
        r.keeper.address = lambda: (_ for _ in ()).throw(ValueError("x"))
    r.run()
    assert why in r.keeper.status()["stuck"]       # one odd email is the count's to say: test_an_odd_email_...
    assert r.keeper.digest_line() == ""                                        # nor is one failed look for the digest
    for _ in range(3):
        r.run()
    r.judged(3)                                    # by now the second is given up on, if Gmail answered at all
    r.run()
    assert why in r.keeper.status()["stuck"] and why in r.keeper.digest_line()
    r.clock.advance(minutes=1)
    ledger.set_meta("last_digest_at", r.clock().isoformat())                   # that digest went out
    r.run()
    assert r.keeper.digest_line() == "" and why in r.keeper.status()["stuck"]  # once; the page goes on saying it
    today = r.keeper.status()["today"]
    assert today == ({"would": 1, "unclear": 1} if fault == "search" else {"would": 1})   # its tries spent, still said
    if fault == "all mail":                        # only this mailbox's searches are left to fail: still not said twice
        r.st.search_refused, r.st.all = True, [ALL]
        r.run()
        assert r.keeper.digest_line() == ""
    r.st.all, r.st.search_refused, r.keeper.connect = [ALL], False, r.connect
    r.keeper.address = lambda: ME
    r.run()
    assert r.row(3) == ("would", "Promotions", "") and r.keeper.status()["stuck"] == ""
    assert r.said() == []                          # never a message


def test_a_look_with_no_email_to_ask_about_does_not_say_all_mail_or_its_searches_work(rig):
    for fault in ("all", "search_refused"):
        r = rig([Mail(1)])
        r.judged(1)
        setattr(r.st, fault, [] if fault == "all" else True)
        for _ in range(6):
            r.run()
        stuck = json.loads(r.ledger.get_meta("mail_keeper_stuck"))
        with r.ledger.tx() as db:                  # the trial lets go of it, so nothing is left to ask about
            db.execute("DELETE FROM mail_pending"), db.execute("DELETE FROM mail_calls")
        r.run()
        assert json.loads(r.ledger.get_meta("mail_keeper_stuck")) == stuck
        assert r.keeper.digest_line()              # its one email given up on, Gmail's searches still fail
        r.mode = "off"
        r.run()
        assert r.keeper.digest_line() == ""        # off, it has nothing to say, and on again it starts afresh
        r.mode = "shadow"
        r.run()
        assert r.keeper.status()["stuck"] == r.keeper.digest_line() == ""
        with r.ledger.tx() as db:
            db.execute("DELETE FROM mail_keeper")


def test_when_all_reading_of_his_mail_is_down_the_digest_says_it_once_by_the_mail_input(rig, ledger):
    r = rig([Mail(1)])
    r.judged(1)
    ledger.input_failed("mail", "couldn't reach Gmail", "unreachable")
    r.keeper.connect = lambda a, p: (_ for _ in ()).throw(OSError("down"))
    for _ in range(6):
        r.run()
    assert r.keeper.digest_line() == "" and "couldn't reach Gmail" in r.keeper.status()["stuck"]
    r.clock.advance(minutes=1)
    ledger.input_ok("mail")                        # the mail reads again and the keeper still can't look
    r.run()
    assert "couldn't reach Gmail" in r.keeper.digest_line()


# -- in the App ----------------------------------------------------------------------------------

@pytest.fixture
def app(rig, ledger, clock, tmp_path):
    """The controller behind Cain's link, with a real keeper that has one email to count tomorrow."""
    a = CainRig(ledger, tmp_path, clock)
    r = a.mail = rig([Mail(1)])
    r.judged(1)
    a.order = []

    class Trial:
        def run(self, paused):
            a.order.append("trial")

        def status(self):
            return {}
    a.c.mail_judge, a.c.mail_keeper, look, r.keeper.chat_id = Trial(), r.keeper, r.keeper.run, None
    r.keeper.run = lambda paused: a.order.append(("keeper", paused)) or look(paused=paused)
    owner, a.c.config = a.c.config.owner_user_id, None
    a.c._bind_owner(owner)
    clock.advance(minutes=15)
    a.c.tick(), a.c.tick()                         # the look, and what it found
    a.said = lambda: [x["text"] for x in ledger.db.execute("SELECT text FROM outbox ORDER BY id")]
    a.page = lambda: render_page(SetupApp(a.vault, a.c.status_box, queue.Queue()), "u1", "Owner")
    return a


COUNT = "Would have filed 1 yesterday (Promotions 1)."


def test_the_controller_runs_the_keeper_after_the_trial_and_the_page_shows_it(app):
    assert app.order == ["trial", ("keeper", False)] * 2 and app.mail.row(1)[0] == "would"
    assert "1 it would file, 0 it would leave in your inbox.</div>" in app.page()
    app.mail.judged(2, mid="<2@shop.example>")
    app.mail.st.all = []
    app.mail.clock.advance(minutes=15)
    app.c.tick(), app.c.tick()
    assert "Gmail isn&#x27;t showing it All Mail" in app.page()
    with app.ledger.tx() as db:
        db.execute("UPDATE mail_keeper SET why='unclear', state='stays'")
    app.c.tick()
    assert "0 it would leave in your inbox, 1 left there because Gmail gave no whole answer." in app.page()
    app.mail.mode = "off"
    app.c.tick()
    assert "Mail filing" not in app.page()


@pytest.mark.parametrize("cain", [True, False])
def test_on_discord_the_count_waits_until_he_has_the_digest(app, clock, cain):
    clock.advance(days=1)
    app.c.tick()
    assert app.ledger.get_meta("digest_held_at") and app.said() == []          # the digest waits for Cain's message
    if cain:
        assert app.handover(kind="digest")["status"] == "ok" and app.said() == []
        app.handover(kind="morning-posted")
        app.c.tick()
        assert app.said() == [COUNT] and "Would have filed 1" in app.link.last()["text"]
    else:
        clock.advance(minutes=41)
        app.c.tick(), app.c.tick()
        assert len(app.said()) == 2 and "didn't post his morning message" in app.said()[0] and app.said()[1] == COUNT
    app.handover(kind="morning-posted")
    app.c.tick()
    assert app.said().count(COUNT) == 1


def test_without_discord_the_count_follows_the_digest_and_a_stop_holds_it(app, clock):
    app.c.discord = None
    clock.advance(days=1)
    app.c._daily(False)
    app.ledger.set_meta("paused", "1")
    app.c._work()
    assert COUNT not in app.said()
    app.ledger.set_meta("paused", "")
    app.c._work()
    kinds = [x["kind"] for x in app.ledger.db.execute("SELECT kind FROM outbox ORDER BY id")]
    assert kinds == ["digest", "reply"] and app.said()[1] == COUNT


def test_a_count_that_fails_costs_no_tick_and_is_tried_again(app, clock):
    clock.advance(days=1)
    app.c.tick()
    count, app.mail.keeper.daily_line = app.mail.keeper.daily_line, lambda: 1 / 0
    assert app.handover(kind="morning-posted")["status"] == "ok" and app.said() == []
    app.mail.keeper.daily_line = count
    app.c.tick()
    assert app.said() == [COUNT]


def test_the_digest_carries_the_line_when_its_looks_do_not_go_through(app, clock):
    app.mail.judged(2, mid="<2@shop.example>")
    app.mail.st.all = []
    for _ in range(6):
        clock.advance(minutes=15)
        app.c.tick(), app.c.tick()
    clock.advance(days=1)
    app.c.tick()
    line = "Mail filing (watching only) hasn't been able to look since"
    for kept in ("last_digest_text", "last_digest_cain_text"):
        assert app.ledger.get_meta(kept).count(line) == 1, kept
    clock.advance(days=1)
    app.c.tick()
    assert line not in app.ledger.get_meta("last_digest_text")


def test_the_app_is_built_with_the_keeper_on_the_trials_worker(tmp_path):
    from harness.__main__ import build
    controller, web, listener = build(str(tmp_path), port=0, family_port=0)
    try:
        assert isinstance(controller.mail_keeper, MailKeeper)
        assert controller.mail_keeper.executor is controller.mail_judge.executor
        assert controller.mail_keeper.status()["mode"] == "off"
    finally:
        web.shutdown(), listener.shutdown()
        controller.executor.shutdown(wait=False)


def test_shipped_values():
    assert mail_keeper.WROTE_DAYS == 180 and mail_keeper.MAX_PER_PASS == 20
    assert CLASSES == {"order_shipping": "Orders", "receipt": "Receipts", "newsletter": "Newsletters",
                       "promotion": "Promotions"}


# -- nothing in it can change mail ---------------------------------------------------------------

def test_the_module_names_no_command_that_changes_mail_and_opens_every_mailbox_read_only():
    text = (SRC / "mail_keeper.py").read_text(encoding="utf-8")
    code = text.split('"""', 2)[2]
    words = ["STORE", "COPY", "MOVE", "APPEND", "EXPUNGE", "CREATE", "DELETE", "RENAME", "FLAGS"]
    assert not [w for w in words if re.search(r"\b" + w + r"\b", code)]
    writers = [r"smtplib", r"\.append\(\s*['\"]", r"\.expunge", r"\.copy\(", r"\.create\(", r"\.delete\(", r"\.rename\(",
               r"\.store\(", r"\.uid\(\s*(?!\"SEARCH\"|\"FETCH\"|command, \*args\))", r"readonly\s*=\s*(?!True\b)",
               r"\bwrite\b"]
    assert not [w for w in writers if re.search(w, code, re.IGNORECASE)]
    # select (always readonly=True), response, list, uid for SEARCH and two FETCHes, logout: all it can send.
    # sock and shutdown only close the line.
    assert sorted(re.findall(r"self\.imap\.(\w+)", code)) == [
        "list", "login", "logout", "response", "select", "shutdown", "sock", "uid", "uid", "uid"]
    assert code.count("imap.login(") == 1 and code.count("self._imap.uid(command, *args)") == 1
    assert code.count("self.imap.select(") == 1 and "self.imap.select(wire, readonly=True)" in code
    assert "BODY.PEEK[" in mail_keeper.HEAD and "BODY[" not in mail_keeper.HEAD and "BODY" not in mail_keeper.MARKS
    assert not hasattr(Session, "store") and not hasattr(MailKeeper, "on_choice")
    for p in SRC.glob("*.py"):                     # and nothing else in the App writes to mail
        other = p.read_text(encoding="utf-8")
        assert "smtplib" not in other, p.name
        if p.name != "mail_keeper.py":
            assert not re.search(r"X-GM-LABELS|[\"']STORE[\"']|\.expunge\(|[\"'](APPEND|COPY|MOVE|EXPUNGE)[\"']", other), p.name
    for name in ("choices.py", "callbacks.py", "commands.py"):                 # no button, no Undo, no Stop hook
        assert "mail_keeper" not in (SRC / name).read_text(encoding="utf-8")
    assert "read-only, for dates from your mail" in (SRC / "vault.py").read_text(encoding="utf-8")


def test_the_session_opens_mailboxes_read_only_on_the_wire(rig):
    r = rig([Mail(1)])
    s = Session(r.connect(), ME, PASSWORD)
    s.select("INBOX"), s.select(s.all_mail())
    s.close()
    assert r.st.stream("EXAMINE") == ["EXAMINE INBOX", "EXAMINE " + ALL] and not r.st.stream("SELECT", "STORE")


def until(ready):
    for _ in range(200):
        if ready():
            return True
        time.sleep(0.05)
    return False


def test_a_login_turned_down_closes_the_connection(rig):
    r = rig([Mail(1)])
    before = r.st.closed
    r.judged(1)
    r.st.no_login = True
    held = []
    r.keeper.connect = lambda a, p: held.append(r.connect()) or held[-1]       # held, so only close() can end it
    r.run()
    assert held and until(lambda: r.st.closed == before + len(held)) and r.row(1) is None


def test_a_pass_that_takes_too_long_is_cut_off_and_records_nothing(rig, monkeypatch):
    """A line now and then keeps the connection's own 30 second limit from ever ending it."""
    r = rig([Mail(1)])
    r.judged(1)
    r.st.stall = threading.Event()
    monkeypatch.setattr(mail_keeper, "PASS_S", 0.5)
    began = time.monotonic()
    r.run()
    assert time.monotonic() - began < 10 and r.row(1) is None                  # it would have gone on for 20 seconds
    r.st.stall.set()
    monkeypatch.undo()
    assert 0 < mail_keeper.PASS_S < RUN_EVERY.total_seconds()
    r.run()
    assert r.row(1) == ("would", "Promotions", "")


def test_the_time_limit_counts_the_time_taken_to_connect(rig, monkeypatch):
    r = rig([Mail(1)])
    r.judged(1)
    monkeypatch.setattr(mail_keeper, "PASS_S", 1.5)
    r.keeper.connect = lambda a, p: time.sleep(2) or r.connect()
    r.run()
    assert r.row(1) is None


def test_the_fake_server_names_anything_that_could_change_mail():
    server = Server([Mail(1)])
    imap = imaplib.IMAP4("127.0.0.1", server.port)
    imap.login(ME, PASSWORD)
    tries = [lambda: imap.select("INBOX"), lambda: imap.select(ALL), imap.expunge, imap.noop,
             lambda: imap.create("x"), lambda: imap.delete("x"), lambda: imap.rename("x", "y")]
    for go in tries[:2]:                           # a read-write open is refused, so nothing after it is selected
        with pytest.raises(imaplib.IMAP4.error):
            go()
    imap.select(ALL, readonly=True)
    for cmd, args in (("FETCH", ("501", "(BODY[])")), ("FETCH", ("501", "(RFC822)")),
                      ("STORE", ("501", "+FLAGS", "(\\Seen)")), ("STORE", ("501", "+X-GM-LABELS", "(\\Trash)")),
                      ("STORE", ("501", "-X-GM-LABELS", "(\\Inbox)")), ("COPY", ("501", "INBOX"))):
        tries.append(lambda cmd=cmd, args=args: imap.uid(cmd, *args))
    for go in tries[2:]:
        with pytest.raises(imaplib.IMAP4.error):
            go()
    assert len(server.state.violations) == 13 and server.state.of(1).labels == PLAIN
    imap.logout()
    server.close()


def test_every_mail_session_checks_gmails_certificate_and_name(monkeypatch, ledger):
    """imaplib's own default checks neither, so a session could be given to someone posing as Gmail."""
    seen = {}

    def fake(host, port, **kw):
        seen.update(kw, host=host, port=port)
        return "the session"
    monkeypatch.setattr(imaplib, "IMAP4_SSL", fake)
    assert mail_dates.open_gmail() == "the session"
    ctx = seen["ssl_context"]
    assert isinstance(ctx, ssl.SSLContext) and ctx.verify_mode == ssl.CERT_REQUIRED and ctx.check_hostname is True
    assert (seen["host"], seen["port"]) == ("imap.gmail.com", 993)
    seen.clear()
    assert mail_dates.Mailbox(ME, PASSWORD).connect() == "the session" and seen["ssl_context"].check_hostname
    seen.clear()                                   # the keeper as the App builds it, with no connect of its own
    k = MailKeeper(ledger, None, address=None, password=None, mode_fn=None, tz="UTC")
    assert k.connect(ME, PASSWORD) == "the session" and seen["ssl_context"].verify_mode == ssl.CERT_REQUIRED
    sources = {p.name: p.read_text(encoding="utf-8") for p in SRC.glob("*.py")}
    assert "IMAP4_SSL" not in sources["mail_keeper.py"]
    opens = [m for s in sources.values() for m in re.findall(r"IMAP4\w*\(", s)]
    assert opens == ["IMAP4_SSL("]                 # one place opens Gmail, it checks, and none opens it in the clear
    for name, text in sources.items():
        assert not re.search(r"CERT_NONE|_create_unverified|check_hostname\s*=\s*False", text), name


def test_no_sender_or_text_reaches_the_logs_the_report_or_the_records(rig, tmp_path, caplog):
    """What leaves the look: counts and fixed words only, when it works, when Gmail refuses with words of its own,
    and when a bug raises with the email in hand."""
    caplog.set_level(logging.DEBUG)
    r = rig([Mail(1, sender="quillfeather@shop.example"), Mail(2, sender="quillfeather@shop.example", bulk=False)])
    path, bot, out = str(tmp_path / outward.NAME), FakeBot(), Outbox(r.ledger, None, sleep=lambda s: None)
    out.api, out.record = bot, outward.Record(path)
    r.judged(1), r.judged(2)
    for error in (imaplib.IMAP4.error, ValueError):
        r.keeper.connect = lambda a, p, error=error: (_ for _ in ()).throw(error("quillfeather said " + PASSWORD))
        r.run()
    r.keeper.connect = r.connect
    r.run()
    assert r.row(1)[0] == "would" and r.row(2) == ("stays", "", "person")
    r.keeper.address = lambda: (_ for _ in ()).throw(ValueError("quillfeather"))   # a bug outside the look
    r.run()
    r.clock.advance(days=1)
    r.digest()
    r.keeper.daily_line()
    assert out.flush() == 1 and bot.texts() == ["Would have filed 1 yesterday (Promotions 1)."]
    said = report.Reporter()
    said.record = out.record
    said.read(r.ledger)
    kept = [str(tuple(x)) for t in ("mail_keeper", "events", "outbox", "meta")
            for x in r.ledger.db.execute(f"SELECT * FROM {t}")]
    everything = "\n".join([caplog.text, json.dumps(said.report()), json.dumps(r.keeper.status()), *kept,
                            pathlib.Path(path).read_text(encoding="utf-8")])
    assert "mail keeper: looked at 2" in everything and "mail_keeper_failed" in everything   # it did look and log
    for private in ("quillfeather", "Example Store", "@shop.example", PASSWORD, ME):
        assert private not in everything, private


# -- the replay -----------------------------------------------------------------------------------

def test_the_replay_logs_nothing_and_nothing_in_the_app_runs_it(rig, caplog):
    caplog.set_level(logging.DEBUG)
    r = rig([Mail(1, sender="quillfeather@shop.example")])
    assert replay(r.connect(), ME, PASSWORD, date(2026, 10, 1), date(2026, 11, 1), lambda uid: "promotion")
    assert not [x for x in caplog.records if x.name.startswith("harness")] and "quillfeather" not in caplog.text
    assert not [p.name for p in SRC.glob("*.py") if p.name != "mail_keeper.py"
                and re.search(r"mail_keeper\.replay|from \.mail_keeper import [^\n]*replay", p.read_text(encoding="utf-8"))]


def test_replay_runs_the_same_rules_over_a_date_range_read_only(rig):
    mails = [Mail(1, day="2026-10-19"), Mail(2, bulk=False, sender="ana@people.example", day="2026-10-25"),
             Mail(3, sender="news@paper.example", day="2026-11-02",
                                                                     extra="List-Id: <news.paper.example>\r\n"), Mail(4, day="2026-11-03"),
             Mail(5, day="2026-12-19"), Mail(6, day="2026-10-18")]
    r = rig(mails, [{"names": "to: news@paper.example", "days": 20}])
    asked = []

    def judge(uid):
        asked.append(uid)
        return {1: "promotion", 4: "money"}.get(uid)

    rows = replay(r.connect(), ME, PASSWORD, date(2026, 10, 19), date(2026, 12, 19), judge, names=True)
    assert asked == [1, 4]                                                     # the model only where code allows
    assert sorted((x["sender"], x["would"], x["why"]) for x in rows) == [
        ("ana@people.example", "", "person"), ("deals@shop.example", "", "model"),
        ("deals@shop.example", "Promotions", ""), ("news@paper.example", "", "wrote")]
    assert all(x["sent"] for x in rows)
    assert not r.st.stream("STORE", "SELECT")


# -- round 1 of pull request 296's review ----------------------------------------------------------

def test_a_greeting_trickled_a_byte_at_a_time_ends_the_look_at_the_limit_and_is_told(rig, monkeypatch):
    """Point 1: the limit was started after connecting, so a stuck greeting held the trial's worker."""
    r = rig([Mail(1)])
    r.judged(1)
    srv, stop = socket.create_server(("127.0.0.1", 0)), threading.Event()

    def drip():
        try:
            conn = srv.accept()[0]
            for b in b"* OK ready\r\n":            # whole after 3.6 seconds
                if stop.wait(0.3):
                    break
                conn.sendall(bytes([b]))
            stop.wait(5)
        except OSError:
            pass
    threading.Thread(target=drip, daemon=True).start()
    monkeypatch.setattr(mail_keeper, "PASS_S", 0.5)
    r.keeper.connect = lambda a, p: imaplib.IMAP4("127.0.0.1", srv.getsockname()[1])
    try:
        began = time.monotonic()
        r.run()
        assert time.monotonic() - began < 2.5 and r.row(1) is None
        assert "couldn't reach Gmail" in r.keeper.status()["stuck"]
    finally:
        stop.set()
        srv.close()


def test_a_lost_line_is_told_even_when_each_pass_settles_an_email(rig):
    """Point 2: an email done before the line dropped cleared the failure, and the drop spent the other's tries."""
    r = rig([Mail(i) for i in range(1, 6)] + [Mail(9)])
    r.st.odd = {9: "drop"}
    r.judged(9)
    for i in range(1, 5):                          # four passes: one email settled, then the line is lost
        r.judged(i)
        r.run()
        assert r.row(i) == ("would", "Promotions", "") and r.row(9) is None
        assert "couldn't reach Gmail" in r.keeper.status()["stuck"]
    assert json.loads(r.ledger.get_meta("mail_keeper_tries")) == {key_of("<9@shop.example>"): [0, "lost"]}   # no try spent
    r.judged(5)
    r.run()                                        # an hour on: the digest says it too
    assert r.row(5)[0] == "would" and "couldn't reach Gmail" in r.keeper.digest_line()


class Stub:
    """An IMAP object that answers OK and keeps what it was asked."""
    def __init__(self, listed=()):
        self.asked, self.listed = [], list(listed)

    def __getattr__(self, name):
        return lambda *a, **k: self.asked.append((name, a, k)) or ("OK", self.listed if name == "list" else [b""])


def test_all_mail_is_named_without_its_quotes_from_gmails_own_list_line():
    """Point 3: as Gmail sends it, \\All after \\HasNoChildren and the name quoted."""
    stub = Stub([b'(\\HasNoChildren) "/" "INBOX"', b'(\\HasChildren \\Noselect) "/" "[Gmail]"',
                 b'(\\All \\HasNoChildren) "/" "[Gmail]/All Mail"', b'(\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"'])
    s = Session(stub, ME, PASSWORD)
    assert s.all_mail() == "[Gmail]/All Mail"
    stub.listed = [b'(\\HasNoChildren \\All) "/" "[Gmail]/Todo \\"el\\" correo"']
    assert s.all_mail() == '[Gmail]/Todo "el" correo'
    with pytest.raises(OSError):
        s.select(s.all_mail())                     # the stub has no UIDVALIDITY to give
    assert [x[1] for x in stub.asked if x[0] == "select"][-1] == ('"[Gmail]/Todo \\"el\\" correo"',)   # quoted again on the wire


def test_anything_but_the_reads_is_refused_at_run_time_before_it_is_sent(rig):
    """Point 4: the session's object, not only its source text."""
    stub = Stub()
    ro = mail_keeper.ReadOnly(stub)
    for go in (lambda: ro.store("1", "+FLAGS", "(\\Seen)"), lambda: ro.copy("1", "x"), lambda: ro.move("1", "x"),
               lambda: ro.expunge(), lambda: ro.append("x", None, None, b""), lambda: ro.create("x"), lambda: ro.delete("x"),
               lambda: ro.select("INBOX"), lambda: ro.select("INBOX", readonly=False),
               lambda: ro.uid("STORE", "1", "+X-GM-LABELS", "(\\Trash)"), lambda: ro.uid("COPY", "1", "x"),
               lambda: ro.uid("MOVE", "1", "x"), lambda: ro.uid("EXPUNGE", "1"),
               lambda: ro.uid("FETCH", "1", "(BODY[])"), lambda: ro.uid("FETCH", "1", "(UID BODY[HEADER])"),
               lambda: ro.uid("FETCH", "1", mail_keeper.MARKS, "x"), lambda: ro.uid("SEARCH", "ALL\r\nA9 EXPUNGE")):
        with pytest.raises(mail_keeper.Refused):
            go()
    assert stub.asked == []
    ro.login(ME, PASSWORD), ro.select("INBOX", readonly=True), ro.list(), ro.uid("SEARCH", "ALL")
    ro.uid("FETCH", "1", mail_keeper.MARKS), ro.uid("FETCH", "1", mail_keeper.HEAD), ro.logout()
    assert [x[0] for x in stub.asked] == ["login", "select", "list", "uid", "uid", "uid", "logout"]
    r = rig([Mail(1)])                             # and on a real session nothing reaches the server
    s = Session(r.connect(), ME, PASSWORD)
    with pytest.raises(mail_keeper.Refused):
        s.imap.uid("STORE", "1", "+FLAGS", "(\\Deleted)")
    s.close()
    assert not r.st.stream("STORE")


LIST = "List-Id: Friends <friends.groups.example>\r\nList-Post: <mailto:friends@groups.example>\r\n"


@pytest.mark.parametrize("sender_line, extra, why", [
    ("From: Ana <ana@people.example>", LIST, "list"),                          # a person's post through a list
    ("From: Ana <ana@people.example>", "List-Id: <friends.groups.example>\r\n", "list"),
    ("From: Friends <friends@groups.example>", LIST, ""),                      # the list's own address
    ("From: Paper <news@paper.example>", "List-Id: <news.paper.example>\r\n", ""),
    ("From: Shop <no-reply@shop.example>", LIST, ""),
    ("From: Ana <ana@people.example>", "", "list"),       # round 2 of 296, point 4: List-Unsubscribe alone
    ("From: Shop <deals@e.shop.example>", "", ""),        # sent from near the host it unsubscribes at
    ("From: Ana <ana@people.example>\r\nFrom: Shop <deals@shop.example>", "", "unreadable"),   # two From lines
    ("From: Ana <ana@people.example>, Shop <deals@shop.example>", "", "unreadable"),          # two mailboxes
    ("From: Shop <deals@shop.example", "", "unreadable"),                     # a defect
    ("From: Shop <deals@shop.example>", "Message-ID: <2@shop.example>\r\n", "unreadable"),  # two Message-IDs
])
def test_a_personal_post_through_a_list_stays_and_odd_headers_are_unreadable(rig, sender_line, extra, why):
    """Point 5: a sure newsletter call was enough to file a friend's post to a group."""
    r = rig([Mail(1, sender_line=sender_line, extra=extra)])
    r.judged(1, kind="newsletter")
    r.run()
    assert r.row(1) == (("stays", "", why) if why else ("would", "Newsletters", ""))


def test_mail_with_no_message_id_is_unreadable(rig):
    m = Mail(1)
    m.head = m.head.replace(b"Message-ID: <1@shop.example>\r\n", b"")
    r = rig([m])
    r.judged(1, kind="newsletter")
    r.run()
    assert r.row(1) == ("stays", "", "unreadable")


def test_counts_are_stamped_with_the_day_mail_came_and_go_by_the_trials_own_call(rig):
    """Point 6: the look's day, and a class taken from what was queued, not from the trial's call."""
    r = rig([Mail(1, day="2026-10-19"), Mail(2), Mail(3), Mail(4)])
    r.judged(1), r.judged(2), r.judged(3), r.judged(4, kind="health")
    r.executor = Later()
    r.keeper = r.make()
    r.clock.advance(minutes=15)
    r.keeper.run(paused=False)
    r.executor.go()                                # looked at; while it was out the trial's calls changed
    with r.ledger.tx() as db:
        db.execute("UPDATE mail_calls SET outcome='leave' WHERE key=?", (key_of("<2@shop.example>"),))
        db.execute("UPDATE mail_pending SET kind='receipt' WHERE key=?", (key_of("<3@shop.example>"),))
    r.keeper.run(paused=False)
    day = lambda n: r.ledger.db.execute("SELECT day FROM mail_keeper WHERE key=?",           # noqa: E731
                                        (key_of(f"<{n}@shop.example>"),)).fetchone()[0]
    assert r.row(1) == ("would", "Promotions", "") and day(1) == "2026-10-19"
    assert r.row(2) == r.row(3) == r.row(4) == ("stays", "", "trial")
    assert day(4) == "2026-10-21"                  # trial-only: the day the trial judged it


def test_a_rebuilt_mailbox_records_no_trial_only_rows(rig):
    """Point 6: they were kept before the look had seen which mailbox it was."""
    r = rig([Mail(1)])
    r.judged(1, kind="health")
    r.st.validity, r.st.next = "8", 2
    r.run()
    assert r.row(1) is None and json.loads(r.ledger.get_meta("mail_keeper_since"))["validity"] == "8"


def test_an_odd_email_settled_ends_its_incident_and_a_later_one_starts_afresh(rig):
    """Point 7: one that used its four tries kept the incident open, so the next odd email was said at once."""
    n = mail_keeper.MAX_TRIES
    r = rig([Mail(i) for i in range(1, 5)])
    r.st.odd = {i: "head" for i in range(1, 5)}
    r.judged(1)
    for _ in range(n):
        r.run()
    assert r.row(1) == ("stays", "", "unclear") and r.keeper._json("mail_keeper_stuck") == {}
    r.clock.advance(hours=2)
    r.judged(2)
    r.run()
    stuck = json.loads(r.ledger.get_meta("mail_keeper_stuck"))
    assert stuck["why"] == "unclear" and stuck["since"] == r.clock().isoformat() and "lasted" not in stuck
    assert r.keeper.status()["stuck"] == r.keeper.digest_line() == ""
    r.run()
    r.judged(3)                                    # odd emails one after another, over an hour: then it is said
    for _ in range(3):
        r.run()
    assert "Gmail isn't giving whole answers" in r.keeper.digest_line()


def test_the_replay_is_held_to_the_time_limit_and_hashes_senders(rig, monkeypatch):
    """Point 9."""
    r = rig([Mail(1, sender="quillfeather@shop.example")])
    rows = replay(r.connect(), ME, PASSWORD, date(2026, 10, 1), date(2026, 11, 1), lambda uid: "promotion")
    assert rows[0]["sender"] == key_of("quillfeather@shop.example") and "quillfeather" not in json.dumps(rows)
    r.st.stall = threading.Event()
    monkeypatch.setattr(mail_keeper, "PASS_S", 0.5)
    began = time.monotonic()
    with pytest.raises((OSError, imaplib.IMAP4.error)):
        replay(r.connect(), ME, PASSWORD, date(2026, 10, 1), date(2026, 11, 1), lambda uid: "promotion")
    assert time.monotonic() - began < 5
    r.st.stall.set()


def test_the_controller_beats_after_the_trial_with_no_keeper(app):
    """Point 9: the trial's own heartbeat had moved into the keeper's block."""
    app.c.mail_keeper, app.order[:] = None, []
    app.c._beat = lambda: app.order.append("beat")
    app.c.tick()
    assert app.order[app.order.index("trial") + 1] == "beat"


# -- round 2 of pull request 296's review ----------------------------------------------------------

def test_a_lost_line_email_does_not_keep_an_unrelated_unclear_incident_open(rig):
    """Point 1: a key held at no tries by a lost line kept the odd email's incident open after it was settled."""
    r = rig([Mail(1), Mail(9)])
    r.st.odd = {1: "head", 9: "drop"}
    r.judged(1), r.judged(9)
    r.run()
    tries = json.loads(r.ledger.get_meta("mail_keeper_tries"))
    assert tries == {key_of("<1@shop.example>"): [1, "unclear"], key_of("<9@shop.example>"): [0, "lost"]}
    with r.ledger.tx() as db:                      # the trial lets go of the lost one
        db.execute("DELETE FROM mail_pending WHERE uid=9")
    r.st.odd = {1: "head"}
    for _ in range(mail_keeper.MAX_TRIES - 1):
        r.run()
    assert r.row(1) == ("stays", "", "unclear") and key_of("<9@shop.example>") in r.ledger.get_meta("mail_keeper_tries")
    assert r.keeper._json("mail_keeper_stuck") == {}


def test_a_refused_mailbox_is_no_lost_line_and_spends_a_try(rig):
    """Point 2: a NO on opening All Mail was taken for a lost line, so it never spent a try."""
    r = rig([Mail(1), Mail(9)])
    r.judged(1)
    r.st.no_examine = ALL
    r.run()
    assert json.loads(r.ledger.get_meta("mail_keeper_tries")) == {key_of("<1@shop.example>"): [1, "unclear"]}
    assert r.keeper._json("mail_keeper_stuck")["why"] == "unclear"
    with pytest.raises(mail_keeper.Declined):      # and on its own, not an OSError
        s = Session(r.connect(), ME, PASSWORD)
        try:
            s.select("[Gmail]/All Mail")
        finally:
            s.close()
    r.st.no_examine, r.st.odd = "", {9: "drop"}    # a real lost line still spends none
    r.judged(9)
    r.run()
    assert json.loads(r.ledger.get_meta("mail_keeper_tries"))[key_of("<9@shop.example>")] == [0, "lost"]
    assert "couldn't reach Gmail" in r.keeper.status()["stuck"]


def test_connecting_is_held_to_the_limit_and_one_stuck_connect_is_never_joined_by_another(rig, monkeypatch, ledger):
    """Point 3: each stalled look left one more thread behind."""
    seen = {}
    monkeypatch.setattr(imaplib, "IMAP4_SSL", lambda host, port, **kw: seen.update(kw))
    monkeypatch.setattr(mail_keeper, "PASS_S", 0.2)
    MailKeeper(ledger, None, address=None, password=None, mode_fn=None, tz="UTC").connect(ME, PASSWORD)
    assert seen["timeout"] == 0.2
    monkeypatch.undo()
    r = rig([Mail(1)])
    r.judged(1)
    monkeypatch.setattr(mail_keeper, "PASS_S", 0.2)
    gate, calls = threading.Event(), []
    r.keeper.connect = lambda a, p: calls.append(1) or gate.wait(30) and None
    before = threading.active_count()
    try:
        for _ in range(4):
            r.run()
            assert "couldn't reach Gmail" in r.keeper.status()["stuck"]
        assert len(calls) == 1 and threading.active_count() <= before + 1
    finally:
        gate.set()
    assert until(lambda: threading.active_count() <= before)
    monkeypatch.undo()
    r.keeper.connect = r.connect
    r.run()
    assert r.row(1) == ("would", "Promotions", "")

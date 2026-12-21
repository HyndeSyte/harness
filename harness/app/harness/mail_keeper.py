"""Which routine mail could be filed out of his inbox: watch only (the mail_keeper option: off or shadow; off
by default, and any other value is off).

This build changes no mail. It reads, over sessions opened read-only, and records what it WOULD file: new
orders, receipts, newsletters and promotions. Filing itself comes in a later build, after its own design review.

Only mail that arrives after shadow was turned on (a mark kept per mailbox: its UIDVALIDITY and highest UID
then), and only while mail_judge is on too. Each step fails open (when it can't tell, the mail would stay):
- Code (sift): only mail with bulk headers; never a thread he wrote in, a sender his sent mail of the last
  WROTE_DAYS days names (to, cc, bcc or text), or mail with a calendar part; never ahead of the date reader.
- The model: the mail trial's own call for that email (mail_judge.py, by Message-ID hash) must be "file", sure,
  and of a kind in CLASSES. No model spend here.

Session can send only EXAMINE, LIST, SEARCH and two FETCHes that peek (tests/test_mail_keeper.py holds it to
that allowlist, and holds this module to no word that changes mail). An answer from Gmail that is incomplete is
no answer: the pass ends and nothing is recorded. Kept (mail_keeper): a Message-ID hash, Gmail's id, the class,
would or stays and why; no sender, subject or text. After the digest, one plain line counts what it would have
filed the day before. replay() runs the same rules over past mail.
"""
from __future__ import annotations

import email
import email.policy
import imaplib
import json
import logging
import os
import re
from concurrent.futures import Executor, Future
from dataclasses import dataclass, field
from datetime import date, timedelta
from email.utils import parseaddr
from typing import Callable
from zoneinfo import ZoneInfo

from . import render
from .ledger import Ledger, iso
from .mail_dates import failure, open_gmail
from .mail_judge import key_of

log = logging.getLogger(__name__)

OPTION = "mail_keeper"
MODES = ("off", "shadow")
INBOX = "\\Inbox"
CLASSES = {"order_shipping": "Orders", "receipt": "Receipts", "newsletter": "Newsletters",
           "promotion": "Promotions"}             # the trial's kind -> the label it would get; other kinds stay
MAX_PER_PASS = 20
WROTE_DAYS = 180
RUN_EVERY = timedelta(minutes=15)
M_AT, M_SINCE, M_LINE = "mail_keeper_at", "mail_keeper_since", "mail_keeper_line"
MARKS = "(UID X-GM-MSGID X-GM-THRID X-GM-LABELS)"
HEAD = "(UID BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID FROM DATE LIST-UNSUBSCRIBE LIST-ID PRECEDENCE)])"
_QUOTED = re.compile(rb'"(?:[^"\\]|\\.)*"')
_LABELS = re.compile(rb'X-GM-LABELS \(((?:"(?:[^"\\]|\\.)*"|[^()"])*)\)')
_TOKEN = re.compile(rb'"((?:[^"\\]|\\.)*)"|([^\s"]+)')
_ADDR = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}")   # safe inside a quoted search word
_ALL = re.compile(rb'\([^)]*\\All\b[^)]*\) (?:"[^"]*"|NIL) (.+)')


def mode(data_dir: str) -> str:
    try:
        with open(os.path.join(data_dir, "options.json"), encoding="utf-8") as f:
            v = json.load(f).get(OPTION)
    except (OSError, ValueError, AttributeError):
        return "off"
    return v if v in MODES else "off"


def _records(data) -> list:
    """A FETCH answer as its records, [text, [(the text before a literal, the literal)]], so one record is never
    read as another (a server may add records nobody asked for)."""
    out: list = []
    for x in data or ():
        text, lit = (x[0], x[1]) if isinstance(x, tuple) else (x, None)
        if not isinstance(text, bytes):
            continue
        if re.match(rb"\d+ \(", text) or not out:
            out.append([text, []])
        else:
            out[-1][0] += b" " + text
        if lit is not None:
            out[-1][1].append((text, lit))
    return out


def _of(data, uid: int, need: bytes):
    """The record about this UID that holds `need`, read outside quoted words (a file name can't pose as an id).
    None: no record names the UID, so it isn't there. One that names it without what was asked (a bare flag
    update can come first) is no answer."""
    named = False
    for text, lits in _records(data):
        bare = _QUOTED.sub(b'""', text)
        m = re.search(rb"\bUID (\d+)", bare)
        if m and int(m.group(1)) == int(uid):
            if need in bare:
                return text, lits
            named = True
    if named:
        raise OSError("fetch")
    return None


class Session:
    """One IMAP session, read-only: every mailbox is opened with EXAMINE, and these methods are all it sends."""

    def __init__(self, imap, address: str, password: str):
        self.imap = imap
        imap.login(address, password)

    def select(self, box: str) -> tuple[str, int]:
        """(its UIDVALIDITY, the highest UID it has given out)."""
        typ, _ = self.imap.select(box, readonly=True)
        if typ != "OK":
            raise OSError("select")

        def num(name: str) -> int:
            got = self.imap.response(name)[1]
            return int(got[0]) if got and got[0] else 0
        return str(num("UIDVALIDITY")), num("UIDNEXT") - 1

    def all_mail(self) -> None:
        """Opens All Mail, found by its \\All mark, not its name: an email's labels are whole only there (an
        inbox fetch doesn't list \\Inbox)."""
        typ, data = self.imap.list()
        names = [m.group(1).decode() for x in data or () if isinstance(x, bytes) and (m := _ALL.match(x))]
        if typ != "OK" or len(names) != 1:
            raise OSError("all mail")
        self.select(names[0])

    def search(self, query: str) -> list[int]:
        typ, data = self.imap.uid("SEARCH", query)
        if typ != "OK":
            raise OSError("search")
        return sorted(int(x) for x in (data[0] or b"").split())

    def fetch(self, uid: int) -> dict | None:
        """Its Gmail ids and labels, from the record for this UID alone. None when it isn't in the mailbox."""
        typ, data = self.imap.uid("FETCH", str(int(uid)), MARKS)
        if typ != "OK":
            raise OSError("fetch")
        got = _of(data, uid, b"X-GM-LABELS")
        if got is None:
            return None
        bare = _QUOTED.sub(b'""', got[0])
        ids = [re.search(k + rb" (\d+)", bare) for k in (rb"X-GM-MSGID", rb"X-GM-THRID")]
        found = _LABELS.search(got[0])
        if found is None or not all(ids):
            raise OSError("fetch")
        return {"msgid": ids[0].group(1).decode(), "thrid": ids[1].group(1).decode(),
                "labels": [(re.sub(rb"\\(.)", rb"\1", a) if a or not b else b).decode("utf-8", "replace")
                           for a, b in _TOKEN.findall(found.group(1))]}

    def head(self, uid: int) -> tuple | None:
        """(whether it has a calendar part, or can't be told; a few peeked headers)."""
        typ, data = self.imap.uid("FETCH", str(int(uid)), HEAD)
        if typ != "OK":
            raise OSError("fetch")
        got = _of(data, uid, b"BODYSTRUCTURE")
        raw = next((lit for text, lit in got[1] if re.search(rb"HEADER\.FIELDS \([A-Z -]+\)\] \{\d+\}$", text)),
                   None) if got else None
        if raw is None:
            return None
        shape = got[0].upper() + b" ".join(lit.upper() for _, lit in got[1] if lit is not raw)
        return (b"BODYSTRUCTURE" not in shape or b'"CALENDAR"' in shape or b'"ICS"' in shape or b".ICS" in shape,
                email.message_from_bytes(raw, policy=email.policy.default))

    def close(self) -> None:
        try:
            self.imap.logout()
        except Exception:
            pass


def _rule(info: dict, calendar: bool, h, key: str | None, me: str) -> str:
    """Why this email stays, from its headers and structure alone, or "" when code leaves it to the model."""
    try:
        sender = parseaddr(str(h.get("From", "")))[1].lower()
        bulk = bool(h.get("List-Unsubscribe") or h.get("List-Id")
                    or str(h.get("Precedence", "")).strip().lower() == "bulk")
        mid = str(h.get("Message-ID", "")).strip()
    except Exception:
        return "unreadable"
    if key is not None and key_of(mid) != key:
        return "mismatch"                          # not the email the trial judged
    if not bulk:
        return "person"
    if calendar:
        return "calendar"
    if not (_ADDR.fullmatch(sender) and _ADDR.fullmatch(me)):
        return "unreadable"
    if sender == me.lower():
        return "own"
    info["sender"] = sender
    return ""


def sift(s: Session, items: list, me: str) -> tuple[list, list]:
    """The code rules over (key, inbox uid, tag) items: (passed: (key, tag, info); stays: (key, why, info)). The
    inbox must be open. A search Gmail won't run raises, so nothing in the pass is recorded."""
    passed, stays = [], []
    for key, uid, tag in items:
        info, top = s.fetch(uid), s.head(uid)
        why = "gone" if not (info and top) else _rule(info, top[0], top[1], key, me)
        (stays if why else passed).append((key, why or tag, {**(info or {}), "head": top[1] if top else None}))
    if not passed:
        return [], stays
    s.all_mail()
    out = []
    for key, tag, info in passed:
        uids = s.search(f"X-GM-MSGID {int(info['msgid'])}")
        got = s.fetch(uids[0]) if len(uids) == 1 else None
        if len(uids) > 1 or (got and got["msgid"] != info["msgid"]):
            raise OSError("lookup")                # two answers, or another email: no answer
        if s.search(f'X-GM-THRID {info["thrid"]} X-GM-RAW "in:sent"'):
            stays.append((key, "thread", info))            # a thread he wrote in, from any of his addresses
        elif s.search('X-GM-RAW "in:sent newer_than:%dd {to:%s cc:%s bcc:%s \\"%s\\"}"'
                      % (WROTE_DAYS, *[info["sender"]] * 4)):
            stays.append((key, "wrote", info))             # his sent mail names them: to, cc, bcc or its text
        elif got is None or INBOX not in got["labels"]:
            stays.append((key, "moved", info))             # he has moved it out of the inbox already
        else:
            out.append((key, tag, info))
    return out, stays


def replay(imap, address: str, password: str, since: date, before: date,
           judge: Callable[[int], str | None]) -> list[dict]:
    """The shipped rules over the inbox mail of a date range, read-only. judge(inbox uid) gives the trial's kind
    for an email it would file, sure, or None; it is asked only about mail the code rules pass. One row an
    email: {"sent", "sender", "would": its class or "", "why": why it stays}. The rows name senders: for the
    machine that holds the mailbox only, never a log. His sent mail is read as it is today."""
    s = Session(imap, address, password)
    try:
        s.select("INBOX")
        uids = s.search(f"SINCE {since:%d-%b-%Y} BEFORE {before:%d-%b-%Y}")
        passed, stays = sift(s, [(None, u, u) for u in uids], address)
    finally:
        s.close()

    def row(info, would, why):
        h = info.get("head") or {}
        return {"sent": str(h.get("Date", "")), "sender": parseaddr(str(h.get("From", "")))[1].lower(),
                "would": would, "why": why}

    rows = [row(info, "", why) for _, why, info in stays]
    for _, uid, info in passed:
        cls = CLASSES.get(judge(uid) or "", "")
        rows.append(row(info, cls, "" if cls else "model"))
    return rows


@dataclass
class Out:
    rows: list = field(default_factory=list)       # (key, class, why it stays, Gmail id)
    validity: str = ""
    top: int = 0
    turn: int = 0                                  # which turning-on this look belongs to
    error: str = ""


class MailKeeper:
    def __init__(self, ledger: Ledger, executor: Executor, *, address: Callable[[], str | None],
                 password: Callable[[], str], mode_fn: Callable[[], str], tz: str,
                 judge_on: Callable[[], bool] = lambda: True, connect: Callable | None = None):
        self.ledger, self.executor, self.address, self.password = ledger, executor, address, password
        self.mode_fn, self.judge_on, self.tz = mode_fn, judge_on, tz
        self.connect = connect or (lambda a, p: open_gmail())
        self.chat_id: int | None = None
        self._future: Future | None = None
        self._turn = 0

    def bind(self, owner: int) -> None:
        self.chat_id = owner

    def _today(self) -> date:
        return self.ledger.now().astimezone(ZoneInfo(self.tz)).date()

    def _since(self) -> dict:
        try:
            v = json.loads(self.ledger.get_meta(M_SINCE) or "{}")
        except ValueError:
            v = {}
        return v if isinstance(v, dict) else {}

    def _mode(self) -> str:
        how = self.mode_fn() if self.judge_on() else "off"      # it goes only by the trial's calls
        return how if how in MODES else "off"

    # -- each tick ------------------------------------------------------------------------
    def run(self, *, paused: bool) -> None:
        try:
            self._collect()
            now, db = self.ledger.now(), self.ledger.db
            if self._mode() == "off":
                self._turn += 1                    # a look still out belongs to before: its answer is dropped
                if self.ledger.get_meta(M_SINCE):
                    with self.ledger.tx() as tx:   # off, then shadow: the mark is taken again, from new mail
                        self.ledger.set_meta(M_SINCE, "", tx)
                return
            address, password = self.address(), self.password()
            last = self.ledger.meta_time(M_AT)
            if (self._future is not None or paused or not (address and password)
                    or (last is not None and now - last < RUN_EVERY)):
                return
            with self.ledger.tx() as tx:
                self.ledger.set_meta(M_AT, iso(now), tx)
            # Only what the trial called "file", of a class kind, that came after shadow was turned on, at or
            # behind the date reader's cursor.
            validity, since = self.ledger.get_meta("mail_validity") or "", self._since()
            todo = [(r["key"], r["uid"], CLASSES[r["kind"]]) for r in db.execute(
                "SELECT p.key, p.uid, p.kind FROM mail_pending p JOIN mail_calls c ON c.key=p.key"
                " WHERE c.outcome='file' AND p.validity=? AND p.uid>? AND p.uid<=? AND p.kind IN (%s)"
                " AND p.key NOT IN (SELECT key FROM mail_keeper) ORDER BY p.uid LIMIT ?"
                % ",".join("?" * len(CLASSES)),
                (validity, int(since.get("uid", 0)), int(self.ledger.get_meta("mail_last_uid") or 0), *CLASSES,
                 MAX_PER_PASS))] if validity and since.get("validity") == validity else []
            self._future = self.executor.submit(self._look, address, password, validity, todo, self._turn)
        except Exception as e:                     # a bug here is a reported failure, never a stopped loop
            log.error("mail keeper: %s", type(e).__name__)
            self.ledger.event("mail_keeper_failed", {"error": type(e).__name__})

    # -- in a worker: it doesn't touch the ledger -------------------------------------------
    def _look(self, address, password, validity, todo, turn) -> Out:
        out, s = Out(turn=turn), None
        try:
            s = Session(self.connect(address, password), address, password)
            got = s.select("INBOX")
            files, stays = sift(s, todo if got[0] == validity else [], address)
            out.rows = ([(key, "", why, "") for key, why, _ in stays]
                        + [(key, cls, "", info["msgid"]) for key, cls, info in files])
            out.validity, out.top = got            # last: a look that failed part way sets no mark
        except (OSError, imaplib.IMAP4.error, EOFError) as e:
            out.error = failure(e)
        except Exception as e:
            out.error = type(e).__name__
        finally:
            if s is not None:
                s.close()
        return out

    # -- back on the main thread -----------------------------------------------------------
    def _collect(self) -> None:
        if self._future is None or not self._future.done():
            return
        fut, self._future = self._future, None
        out: Out = fut.result()
        if out.turn != self._turn or self._mode() != "shadow":
            return                                 # looked before it was turned off: neither a mark nor a row
        now, day, n = iso(self.ledger.now()), self._today().isoformat(), 0
        with self.ledger.tx() as db:
            if out.validity and self._since().get("validity") != out.validity:
                # Just turned on, or a rebuilt mailbox: only mail that comes after this is ever looked at.
                self.ledger.set_meta(M_SINCE, json.dumps({"validity": out.validity, "uid": out.top}), db)
            elif not out.error:
                for key, cls, why, msgid in out.rows:
                    n += db.execute("INSERT OR IGNORE INTO mail_keeper(key, cls, state, why, msgid, day, at)"
                                    " VALUES(?,?,?,?,?,?,?)", (key, cls, "stays" if why else "would", why, msgid,
                                                               day, now)).rowcount
        if n or out.error:
            log.info("mail keeper: looked at %d%s", n, f"; stopped: {out.error}" if out.error else "")
            self.ledger.event("mail_kept", {"looked": n, "error": out.error})

    # -- what he sees ----------------------------------------------------------------------
    def daily_line(self) -> None:
        """After the digest, while shadow is on: a plain count of what it would have filed the day before."""
        today = self._today()
        if self.chat_id is None or self._mode() != "shadow" or self.ledger.get_meta(M_LINE) == today.isoformat():
            return
        with self.ledger.tx() as db:
            self.ledger.set_meta(M_LINE, today.isoformat(), db)
            rows = db.execute("SELECT cls, COUNT(*) AS n FROM mail_keeper WHERE state='would' AND day=?"
                              " GROUP BY cls ORDER BY n DESC, cls",
                              ((today - timedelta(days=1)).isoformat(),)).fetchall()
            if rows:
                self.ledger.enqueue(chat_id=self.chat_id, kind="reply", db=db, text=render.fit(
                    f"Would have filed {sum(r['n'] for r in rows)} yesterday ("
                    + ", ".join(f"{r['cls']} {r['n']}" for r in rows) + ")."))

    def status(self) -> dict:
        """For the status page: counts only."""
        return {"mode": self._mode(), "today": {r["state"]: r["n"] for r in self.ledger.db.execute(
            "SELECT state, COUNT(*) AS n FROM mail_keeper WHERE day=? GROUP BY state",
            (self._today().isoformat(),))}}

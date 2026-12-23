"""Which routine mail could be filed out of his inbox: watch only (the mail_keeper option: off, the default and
any other value, or shadow). It changes no mail: it reads, over read-only sessions, and records what it WOULD file.

Only mail that arrives after shadow was turned on (a mark: the inbox's UIDVALIDITY and highest UID then), and only
while mail_judge is on too. When a step can't tell, the mail would stay:
- Code (sift): only mail with bulk headers; never a thread he wrote in, a sender his sent mail of the last
  WROTE_DAYS days names (to, cc, bcc or text), or mail with a calendar part; never ahead of the date reader.
- The model: the mail trial's own call for that email (mail_judge.py, by Message-ID hash) must be "file", sure,
  and of a kind in CLASSES.

Session can send only EXAMINE, LIST, SEARCH and two FETCHes that peek (its tests hold it to that). A missing or
incomplete answer is no answer: that email is tried again, after the others, and at MAX_TRIES looks it is left
alone for good ("unclear": it stays). Kept (mail_keeper): a Message-ID hash, Gmail's id, the class, would or stays
and why ("trial": by the trial's call alone, Gmail isn't asked); no sender, subject or text. Once he has the
digest, one plain line counts what it would have filed the day before. When it can't look, the status page says so
and, if that lasts, one digest.
"""
from __future__ import annotations

import email
import email.policy
import imaplib
import json
import logging
import os
import re
import socket
import threading
import time
from concurrent.futures import Executor, Future
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from email.utils import parseaddr
from typing import Callable, Iterator
from zoneinfo import ZoneInfo

from . import render
from .inputs import MAIL, down
from .ledger import Ledger, iso
from .mail_dates import WORDS, failure, open_gmail
from .mail_judge import key_of

log = logging.getLogger(__name__)

OPTION = "mail_keeper"
MODES = ("off", "shadow")
INBOX = "\\Inbox"
CLASSES = {"order_shipping": "Orders", "receipt": "Receipts", "newsletter": "Newsletters",
           "promotion": "Promotions"}  # the trial's kind -> the label it would get; other kinds stay
MAX_PER_PASS = 20
AGAIN = 5  # of those, places kept for emails tried before
WROTE_DAYS = 180
RUN_EVERY = timedelta(minutes=15)
PASS_S = 300  # the most one pass may hold the trial's worker
MAX_TRIES = 4  # looks at one email Gmail gives no whole answer about
UNCLEAR = "unclear"
M_AT, M_SINCE, M_LINE = "mail_keeper_at", "mail_keeper_since", "mail_keeper_line"
M_TRIES = "mail_keeper_tries"  # {key: [looks so far without a whole answer, why the last one failed]}
M_STUCK = "mail_keeper_stuck"  # why it can't look, since when, and when that had lasted
LASTING = timedelta(hours=1)  # longer than MAX_TRIES looks at one odd email
HIDDEN, SEARCH = "all mail", "search"  # SEARCH: a search refused or unanswered; open until one goes through
STUCK = {**WORDS, UNCLEAR: "Gmail isn't giving whole answers about your email",
         SEARCH: "Gmail isn't answering its searches",
         HIDDEN: "Gmail isn't showing it All Mail (Show in IMAP, under Labels in Gmail's settings)"}
# The only parts, with pictures, that can't hold an invitation unseen. Mail with any other stays.
PARTS = ((b"TEXT", b"PLAIN"), (b"TEXT", b"HTML"), (b"TEXT", b"X-AMP-HTML"), (b"APPLICATION", b"PDF"))
MARKS = "(UID X-GM-MSGID X-GM-THRID X-GM-LABELS INTERNALDATE)"
HEAD = "(UID BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID FROM DATE LIST-UNSUBSCRIBE LIST-ID LIST-POST PRECEDENCE)])"
_QUOTED = re.compile(rb'"(?:[^"\\]|\\.)*"')
_LABELS = re.compile(rb'X-GM-LABELS \(((?:"(?:[^"\\]|\\.)*"|[^()"])*)\)')
_TOKEN = re.compile(rb'"((?:[^"\\]|\\.)*)"|([^\s"]+)')
_ADDR = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}")  # safe inside a quoted search word
_WORD = re.compile(rb'"((?:[^"\\]|\\.)*)"|\{\d+\}|([()])|([^\s()"]+|")')
_ALL = re.compile(rb'\([^)]*\\All\b[^)]*\) (?:"[^"]*"|NIL) (?:"((?:[^"\\]|\\.)*)"|([^\s"]+))$')
_MID = re.compile(r"<[^<>\s@]+@[^<>\s@]+>")
_NOREPLY = re.compile(r"(no-?reply|do-?not-?reply)\b.*@", re.I)
LOST = "lost"  # the line was lost at it: no try spent


def mode(data_dir: str) -> str:
    try:
        with open(os.path.join(data_dir, "options.json"), encoding="utf-8") as f:
            v = json.load(f).get(OPTION)
    except (OSError, ValueError, AttributeError):
        return "off"
    return v if v in MODES else "off"


class Unclear(Exception):
    """No whole answer about one email. The connection is fine."""


class Rebuilt(Exception):
    """A mailbox was numbered afresh since this session first opened it."""


class Unsearched(Unclear):
    """No whole answer to a search: the mailbox's searches, not one email."""


class Declined(imaplib.IMAP4.error):
    """Gmail said no (a NO): the line is fine, so it is no lost line."""


class Refused(Exception):
    """Not one of the reads: never sent."""


class ReadOnly:
    """The IMAP object held to the reads at run time: anything else raises before it is sent."""

    def __init__(self, imap):
        self._imap = imap

    def __getattr__(self, name):
        if name in ("login", "logout", "list", "response", "shutdown", "sock"):
            return getattr(self._imap, name)
        raise Refused(name)

    def select(self, box, **kw):
        if kw != {"readonly": True}:
            raise Refused("select")
        return self._imap.select(box, readonly=True)

    def uid(self, command, *args):
        if (any("\r" in str(a) or "\n" in str(a) for a in args)
                or not (command == "SEARCH" or command == "FETCH" and len(args) == 2 and args[1] in (MARKS, HEAD))):
            raise Refused(command)
        return self._imap.uid(command, *args)


def _in_time(go: Callable, limit: float, held: list):
    """go() on its own thread, waited for until limit. One stuck (a greeting a byte at a time) is left behind,
    closed if it ever comes back, and the look fails. While one is (held), none is started: the look fails."""
    if held and held[0].is_alive():
        raise TimeoutError("connect")
    got, lock = {}, threading.Lock()

    def run():
        try:
            v = go()
        except Exception as e:  # anything else: the wait runs out, and the look fails
            v = e
        with lock:
            late, got["v"] = "late" in got, v
        if late and hasattr(v, "shutdown"):
            v.shutdown()
    t = threading.Thread(target=run, daemon=True)
    held[:] = [t]
    t.start()
    t.join(max(0.0, limit))
    with lock:
        v = got["v"] if "v" in got else got.setdefault("late", TimeoutError("connect"))
    if isinstance(v, BaseException):
        raise v
    return v


def _records(data) -> list:
    """A FETCH answer as its records, [text, [(the text before a literal, the literal)]]: some may be unasked."""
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


def _blank(text: bytes) -> bytes:  # quoted words blanked, each place kept
    return _QUOTED.sub(lambda m: b'"' + b"x" * (len(m.group()) - 2) + b'"', text)


def _of(data, uid: int, need: bytes):
    """The record about this UID that holds `need`, read outside quoted words (a file name can't pose as an id).
    None: no record names the UID. Only ones without what was asked (a bare flag update) are no answer."""
    named = False
    for text, lits in _records(data):
        bare = _QUOTED.sub(b'""', text)
        m = re.search(rb"\bUID (\d+)", bare)
        if m and int(m.group(1)) == int(uid):
            if need in bare:
                return text, lits
            named = True
    if named:
        raise Unclear
    return None


def _shape(text: bytes, lits: list) -> list | None:
    """The words of a record's BODYSTRUCTURE, in capitals, or None unless every bracket closes (none past 50 deep)
    and every part has a part's whole shape and is one of PARTS or a picture."""
    after, given, stack = False, iter(lits), []
    for m in _WORD.finditer(text):
        word, bracket, atom = m.groups()
        if word is None and not bracket and atom is None:
            word = next(given, (b"", None))[1]  # a literal: its value came beside the text
            if word is None:
                return None
        if not after:
            after = atom is not None and atom.upper() == b"BODYSTRUCTURE"
        elif bracket == b"(":
            if len(stack) >= 50:
                return None
            stack.append([])
        elif not stack:
            return None  # NIL, or a word: no structure
        elif bracket:
            top = stack.pop()
            if not stack:
                return _words(top) if _part(top) else None
            stack[-1].append(top)
        elif word is not None:
            stack[-1].append(word.upper())
        elif atom.upper() == b"NIL" or atom.isdigit():
            stack[-1].append(int(atom) if atom.isdigit() else None)
        else:
            return None
    return None


# What each field of a part may be, by its letter in _fits.
_FIELD = {"w": lambda x: isinstance(x, bytes) and x != b"",  # a word
          "n": lambda x: isinstance(x, int),
          "s": lambda x: x is None or isinstance(x, bytes),
          "p": lambda x: x is None or _strings(x) and len(x) % 2 == 0,  # names and values
          "d": lambda x: x is None or isinstance(x, list) and len(x) == 2 and _fits(x, "wp"),  # disposition
          "l": lambda x: x is None or isinstance(x, bytes) or _strings(x)}  # language


def _strings(x) -> bool:
    return isinstance(x, list) and x != [] and all(isinstance(w, bytes) for w in x)


def _fits(p: list, need: str, more: str = "") -> bool:
    """Whether these are the fields a part must have, in order, then any of those it may have, and no others."""
    return len(need) <= len(p) <= len(need + more) and all(_FIELD[k](x) for k, x in zip(need + more, p))


def _part(p) -> bool:
    """The shape first (RFC 3501), then the type."""
    if not isinstance(p, list):
        return False
    n = next((i for i, x in enumerate(p) if not isinstance(x, list)), len(p))
    if n:  # parts, then how they go together
        return _fits(p[n:], "w", "pdls") and all(_part(x) for x in p[:n])
    # type, subtype, parameters, id, description, encoding, size and, for text, lines; then checksum and the rest
    return (_fits(p, "wwpsswn" + "n" * (p[:1] == [b"TEXT"]), "sdls")
            and (p[0] == b"IMAGE" or (p[0], p[1]) in PARTS))


def _words(p: list) -> list:
    return [w for x in p for w in (_words(x) if isinstance(x, list) else [x] if isinstance(x, bytes) else [])]


class Session:
    """One IMAP session, read-only: every mailbox is opened with EXAMINE, and these methods are all it sends.
    With a limit, the line is cut after that many seconds."""

    def __init__(self, imap, address: str, password: str, limit: float | None = None):
        self.imap, self._timer, self._validity = ReadOnly(imap), None, {}
        try:
            if limit is not None:
                self._timer = threading.Timer(limit, self._cut)
                self._timer.daemon = True
                self._timer.start()
            self.imap.login(address, password)
        except BaseException:
            self.close()
            raise

    def _cut(self) -> None:
        try:  # the line alone: its TLS stays, so nothing goes in the clear
            socket.socket.shutdown(self.imap.sock, socket.SHUT_RDWR)
        except OSError:
            pass

    def select(self, box: str) -> tuple[str, int]:
        """(its UIDVALIDITY, the highest UID it has given out): both, or a mark could take in mail from before.
        Rebuilt when it isn't the UIDVALIDITY of its first opening."""
        wire = box if box == "INBOX" else '"%s"' % box.replace("\\", "\\\\").replace('"', '\\"')
        typ, _ = self.imap.select(wire, readonly=True)
        if typ != "OK":
            raise Declined("select")

        def num(name: str) -> int:
            got = self.imap.response(name)[1]
            if not (got and got[0] and int(got[0]) > 0):
                raise OSError("select")
            return int(got[0])
        validity = str(num("UIDVALIDITY"))
        if self._validity.setdefault(box, validity) != validity:
            raise Rebuilt
        return validity, num("UIDNEXT") - 1

    def all_mail(self) -> str:
        """The name of All Mail, by its \\All mark: an email's labels are whole only there."""
        typ, data = self.imap.list()
        names = [re.sub(rb"\\(.)", rb"\1", m.group(1)).decode() if m.group(1) is not None else m.group(2).decode()
                 for x in data or () if isinstance(x, bytes) and (m := _ALL.match(x))]  # its quotes off
        if typ != "OK" or len(names) != 1:
            raise OSError(HIDDEN)
        return names[0]

    def search(self, query: str) -> list[int]:
        try:
            typ, data = self.imap.uid("SEARCH", query)
        except imaplib.IMAP4.abort:
            raise
        except imaplib.IMAP4.error:  # a BAD
            raise Unsearched from None
        if typ != "OK" or not data or not all(isinstance(x, bytes) for x in data):
            raise Unsearched  # none found is an empty answer; no answer at all is not that
        return sorted(int(x) for part in data for x in part.split())

    def fetch(self, uid: int) -> dict | None:
        """Its Gmail ids and labels, from the record for this UID alone. None when it isn't in the mailbox."""
        typ, data = self.imap.uid("FETCH", str(int(uid)), MARKS)
        if typ != "OK":
            raise Unclear
        got = _of(data, uid, b"X-GM-LABELS")
        if got is None:
            return None
        bare = _QUOTED.sub(b'""', got[0])
        ids = [re.search(k + rb" (\d+)", bare) for k in (rb"X-GM-MSGID", rb"X-GM-THRID")]
        found, at = _LABELS.search(got[0]), re.search(rb'INTERNALDATE "', _blank(got[0]))  # outside quoted words
        try:
            came = datetime.strptime(got[0][at.end():at.end() + 26].decode(), "%d-%b-%Y %H:%M:%S %z")
        except (AttributeError, ValueError):
            raise Unclear from None
        if found is None or not all(ids):
            raise Unclear
        return {"msgid": ids[0].group(1).decode(), "thrid": ids[1].group(1).decode(), "came": came,
                "labels": [(re.sub(rb"\\(.)", rb"\1", a) if a or not b else b).decode("utf-8", "replace")
                           for a, b in _TOKEN.findall(found.group(1))]}

    def head(self, uid: int) -> tuple:
        """(whether it has a calendar part, or can't be told; a few peeked headers). It is there: fetch found it."""
        typ, data = self.imap.uid("FETCH", str(int(uid)), HEAD)
        got = _of(data, uid, b"BODYSTRUCTURE") if typ == "OK" else None
        raw = next((lit for text, lit in got[1] if re.search(rb"HEADER\.FIELDS \([A-Z -]+\)\] \{\d+\}$", text)),
                   None) if got else None
        if raw is None:
            raise Unclear
        words = _shape(*got)  # =? below: a file name in code, so it can't be told
        return (words is None or any(re.search(rb"^CALENDAR$|\.[IV]CS|=\?", w) for w in words),
                email.message_from_bytes(raw, policy=email.policy.default))

    def close(self) -> None:
        try:
            self.imap.logout()
        except Exception:
            try:
                self.imap.shutdown()
            except Exception:
                pass
        if self._timer is not None:
            self._timer.cancel()


def _one(h, name: str):
    """The header's one value: None when it is missing, given twice or has a defect."""
    got = h.get_all(name) or []
    return got[0] if len(got) == 1 and not got[0].defects else None


def _near(sender: str, unsub: str) -> bool:
    """Whether the sender's host is one List-Unsubscribe names, or above or below it (shop.example, e.shop.example)."""
    a = "." + sender.rpartition("@")[2]
    return any(min(a, b, key=len).count(".") > 1 and (a.endswith(b) or b.endswith(a)) for b in
               ("." + u for u in re.findall(r"<(?:mailto:[^<>@\s]+@|https?://)([a-z0-9.-]+)", unsub.lower())))


def _rule(info: dict, calendar: bool, h, key: str | None, me: str) -> str:
    """Why this email stays, from its headers and structure alone, or "" when code leaves it to the model."""
    try:
        frm, mid = _one(h, "From"), str(_one(h, "Message-ID") or "").strip()
        boxes = frm.addresses if frm is not None else ()
        sender = boxes[0].addr_spec.lower() if len(boxes) == 1 else ""
        lid, post, unsub = (str(h.get(x, "")) for x in ("List-Id", "List-Post", "List-Unsubscribe"))
        bulk = bool(unsub or lid or post
                    or str(h.get("Precedence", "")).strip().lower() == "bulk")
    except Exception:
        return "unreadable"
    if h.defects or not (sender and _MID.fullmatch(mid)):
        return "unreadable"
    if key is not None and key_of(mid) != key:
        return "mismatch"  # not the email the trial judged
    if not bulk:
        return "person"
    if calendar:
        return "calendar"
    if not (_ADDR.fullmatch(sender) and _ADDR.fullmatch(me)):
        return "unreadable"
    if sender == me.lower():
        return "own"
    if lid or post or unsub:  # a post to a list may be a person's: only the list's own address or a no-reply goes on
        own = {m.group(1).lower() for x in (post, unsub) for m in re.finditer(r"<mailto:([^>?\s]+)", x, re.I)}
        own |= {m.group(1).lower() for m in (re.search(r"<([^<>\s]+)>", lid),) if m}  # name.host
        near = not (lid or post) and _near(sender, unsub)  # List-Unsubscribe alone: or a host it names
        if not (_NOREPLY.match(sender) or sender in own or sender.replace("@", ".") in own or near):
            return "list"
    info["sender"] = sender
    return ""


def _why(s: Session, uid: int, info: dict, key: str | None, me: str, everything: str) -> str:
    """Why one email stays by the code rules, or "". Each mailbox is opened afresh, so nothing left over from
    another email's half answer is read as this one's."""
    s.select("INBOX")
    got = s.fetch(uid)
    if got is None:
        if s.search(f"UID {int(uid)}"):  # gone only when Gmail says no email has that number
            raise Unclear
        return "gone"
    calendar, h = s.head(uid)
    info.update(got, head=h)
    if why := _rule(info, calendar, h, key, me):
        return why
    s.select(everything)
    uids = s.search(f"X-GM-MSGID {int(info['msgid'])}")
    got = s.fetch(uids[0]) if len(uids) == 1 else None
    if uids and (got is None or got["msgid"] != info["msgid"]):
        raise Unclear  # two answers, half of one, or another email's
    if s.search(f'X-GM-THRID {info["thrid"]} X-GM-RAW "in:sent"'):
        return "thread"  # a thread he wrote in, from any of his addresses
    if s.search('X-GM-RAW "in:sent newer_than:%dd {to:\\"%s\\" cc:\\"%s\\" bcc:\\"%s\\" \\"%s\\"}"'
                % (WROTE_DAYS, *[info["sender"]] * 4)):
        return "wrote"  # his sent mail names them: to, cc, bcc or its text
    return "" if got and INBOX in got["labels"] else "moved"  # moved out of the inbox already


def sift(s: Session, items: list, me: str) -> Iterator[tuple]:
    """The code rules over (key, inbox uid, tag) items, each given as (key, tag, why it stays or "", info) as it
    is settled. One with no whole answer is UNCLEAR and the rest go on; one the line was lost at is LOST, and
    that is raised after it. Rebuilt is raised too: then none of them count."""
    everything = s.all_mail() if items else ""
    for key, uid, tag in items:
        info: dict = {}
        try:
            why = _why(s, uid, info, key, me, everything)
        except (Rebuilt, Refused):
            raise
        except (OSError, EOFError, imaplib.IMAP4.abort):
            yield key, tag, LOST, info
            raise
        except Unsearched:
            yield key, tag, SEARCH, info
        except Exception:
            yield key, tag, UNCLEAR, info
        else:
            yield key, tag, why, info


def replay(imap, address: str, password: str, since: date, before: date,
           judge: Callable[[int], str | None], names: bool = False) -> list[dict]:
    """The shipped rules over the past inbox mail of a date range, read-only. judge(inbox uid) gives the trial's kind
    for an email it would file, sure, or None; it is asked only about mail the code rules pass. One row an email:
    {"sent", "sender", "would": its class or "", "why": why it stays}. Senders hashed, unless names; the pass is
    held to PASS_S like a look."""
    s = Session(imap, address, password, PASS_S)
    try:
        s.select("INBOX")
        uids = s.search(f"SINCE {since:%d-%b-%Y} BEFORE {before:%d-%b-%Y}")
        found = list(sift(s, [(None, u, u) for u in uids], address))
    finally:
        s.close()
    rows = []
    for _, uid, why, info in found:
        h, cls = info.get("head") or {}, "" if why else CLASSES.get(judge(uid) or "", "")
        sender = parseaddr(str(h.get("From", "")))[1].lower()
        rows.append({"sent": str(h.get("Date", "")), "sender": sender if names else key_of(sender),
                     "would": cls, "why": why or ("" if cls else "model")})
    return rows


@dataclass
class Out:
    rows: list = field(default_factory=list)  # as _keep takes them, or LOST
    validity: str = ""
    top: int = 0
    turn: int = 0  # which turning-on this look belongs to
    error: str = ""  # it couldn't look, or lost the line: rows that went through don't clear it
    unclear: bool = False  # an email had no whole answer


class MailKeeper:
    def __init__(self, ledger: Ledger, executor: Executor, *, address: Callable[[], str | None],
                 password: Callable[[], str], mode_fn: Callable[[], str], tz: str,
                 judge_on: Callable[[], bool] = lambda: True, connect: Callable | None = None):
        self.ledger, self.executor, self.address, self.password = ledger, executor, address, password
        self.mode_fn, self.judge_on, self.tz = mode_fn, judge_on, tz
        self.connect = connect or (lambda a, p: open_gmail(min(30, PASS_S)))
        self.chat_id: int | None = None
        self._future: Future | None = None
        self._turn, self._held = 0, []  # the connect thread left behind, if one is

    def bind(self, owner: int) -> None:
        self.chat_id = owner

    def _today(self) -> date:
        return self.ledger.now().astimezone(ZoneInfo(self.tz)).date()

    def _json(self, key: str) -> dict:
        try:
            v = json.loads(self.ledger.get_meta(key) or "{}")
        except ValueError:
            v = {}
        return v if isinstance(v, dict) else {}

    def _since(self) -> dict:
        v = self._json(M_SINCE)
        ok = v.get("validity") and type(v.get("uid")) is int and v["uid"] >= 0
        return v if ok else {}  # anything less is no mark, so nothing is looked at by it

    def _tries(self) -> dict:
        return {k: v for k, v in self._json(M_TRIES).items() if isinstance(v, list) and len(v) == 2}

    def _note(self, why: str) -> None:
        """What stops its looks, or "" when one went through. Not lasting while his mail can't be read at all: he
        is told that already (inputs.py)."""
        was, now = self._json(M_STUCK), self.ledger.now()
        new = {"since": iso(now), **was, "why": why} if why else {}
        if why and "lasted" not in was and now - datetime.fromisoformat(new["since"]) >= LASTING:
            mail = self.ledger.inputs().get(MAIL)
            if not (mail and down(mail)):
                new["lasted"] = iso(now)
        if new != was:
            self.ledger.set_meta(M_STUCK, json.dumps(new))

    def _mode(self) -> str:
        how = self.mode_fn() if self.judge_on() else "off"  # it goes only by the trial's calls
        return how if how in MODES else "off"

    def run(self, *, paused: bool) -> None:
        try:
            self._collect()
            if not paused:
                self.daily_line()
            now, db = self.ledger.now(), self.ledger.db
            if self._mode() == "off":
                self._turn += 1  # a look still out belongs to before: its answer is dropped
                if self.ledger.get_meta(M_SINCE) or self.ledger.get_meta(M_AT):
                    with self.ledger.tx() as tx:  # off, then shadow: the mark is taken again, from new mail
                        self.ledger.set_meta(M_SINCE, "", tx)
                        self.ledger.set_meta(M_AT, "", tx)  # and at once, not after the rest of the interval
                return
            address, password = self.address(), self.password()
            last = self.ledger.meta_time(M_AT)
            if (self._future is not None or paused or not (address and password)
                    or (last is not None and now - last < RUN_EVERY)):
                return
            # What the trial judged since shadow was turned on, at or behind the date reader's cursor. Gmail is
            # asked about what it called "file", of a class kind; the rest stays by that call.
            validity, since = self.ledger.get_meta("mail_validity") or "", self._since()
            new = db.execute(
                "SELECT p.key, p.uid, p.kind, p.judged_at, c.outcome FROM mail_pending p JOIN mail_calls c"
                " ON c.key=p.key WHERE p.validity=? AND p.uid>? AND p.uid<=? AND p.key NOT IN (SELECT key FROM mail_keeper)"
                " ORDER BY p.uid", (validity, since["uid"], int(self.ledger.get_meta("mail_last_uid") or 0))
                ).fetchall() if validity and since.get("validity") == validity else []
            day = {r["key"]: self._day(datetime.fromisoformat(r["judged_at"])) for r in new}
            todo = [(r["key"], r["uid"], (CLASSES[r["kind"]], day[r["key"]])) for r in new
                    if r["outcome"] == "file" and r["kind"] in CLASSES]
            asked, tries = {t[0] for t in todo}, self._tries()
            fresh = [t for t in todo if t[0] not in tries]
            again = sorted((t for t in todo if t[0] in tries), key=lambda t: -tries[t[0]][0])
            again = again[:max(AGAIN, MAX_PER_PASS - len(fresh))]
            todo = fresh[:MAX_PER_PASS - len(again)] + again  # those tried before go last, but always go
            self.ledger.set_meta(M_AT, iso(now))
            trial = [(r["key"], "", "trial", "", day[r["key"]]) for r in new if r["key"] not in asked]
            self._future = self.executor.submit(self._look, address, password, validity, todo, trial, self._turn)
        except Exception as e:  # a bug here is a reported failure, never a stopped loop
            log.error("mail keeper: %s", type(e).__name__)
            self.ledger.event("mail_keeper_failed", {"error": type(e).__name__})
            self._note("unexpected")

    def _day(self, at: datetime) -> str:
        return at.astimezone(ZoneInfo(self.tz)).date().isoformat()

    def _keep(self, db, rows: list) -> int:
        """(key, class, why it stays, Gmail id, the day it came) rows, each email once; how many were new."""
        now = iso(self.ledger.now())
        return sum(db.execute("INSERT OR IGNORE INTO mail_keeper(key, cls, state, why, msgid, day, at)"
                              " VALUES(?,?,?,?,?,?,?)", (key, cls, "stays" if why else "would", why, msgid, day,
                                                         now)).rowcount for key, cls, why, msgid, day in rows)

    # -- in a worker: it doesn't touch the ledger
    def _look(self, address, password, validity, todo, trial, turn) -> Out:
        out, s = Out(turn=turn), None
        try:
            began = time.monotonic()  # PASS_S holds it all: connecting (DNS, TLS, greeting) through logout
            imap = _in_time(lambda: self.connect(address, password), PASS_S, self._held)
            s = Session(imap, address, password, max(0, PASS_S - (time.monotonic() - began)))
            out.validity, out.top = s.select("INBOX")
            same = out.validity == validity
            out.rows += trial if same else []  # only in the mailbox the trial judged them in
            for key, (cls, day), why, info in sift(s, todo if same else [], address):
                day = self._day(info["came"]) if "came" in info else day  # the day it came, not the look's
                out.rows.append((key, "", why, "", day) if why else (key, cls, "", info["msgid"], day))
                out.unclear |= why == UNCLEAR
                out.error = SEARCH if why == SEARCH else out.error
        except Rebuilt:
            out = Out(turn=turn, error="rebuilt")  # nothing from this look counts
        except (OSError, imaplib.IMAP4.error, EOFError) as e:
            out.error = HIDDEN if e.args == (HIDDEN,) else failure(e)
        except Exception as e:
            out.error = type(e).__name__
        finally:
            if s is not None:
                s.close()
        return out

    # -- back on the main thread
    def _collect(self) -> None:
        if self._future is None or not self._future.done():
            return
        fut, self._future = self._future, None
        out: Out = fut.result()
        if out.turn != self._turn or self._mode() != "shadow":
            return  # looked before it was turned off: neither a mark nor a row
        n = 0
        with self.ledger.tx() as db:
            if out.validity and self._since().get("validity") != out.validity:
                # Just turned on, or a rebuilt mailbox: only mail that comes after this is ever looked at.
                self.ledger.set_meta(M_SINCE, json.dumps({"validity": out.validity, "uid": out.top}), db)
                self.ledger.set_meta(M_TRIES, "", db)
                self.ledger.set_meta(M_STUCK, "", db)
            elif out.rows:  # each is whole by itself, whatever stopped the look after it
                tries, rows = self._tries(), []
                for key, cls, why, msgid, day in out.rows:
                    had = tries.pop(key, [0, LOST])
                    if why == LOST:
                        tries[key] = had  # no try spent; it goes after the others
                    elif why in (UNCLEAR, SEARCH) and had[0] + 1 < MAX_TRIES:
                        tries[key] = [had[0] + 1, why]
                    else:
                        why = UNCLEAR if why == SEARCH else why
                        call = db.execute("SELECT c.outcome, p.kind FROM mail_calls c LEFT JOIN mail_pending p"
                                          " ON p.key=c.key WHERE c.key=?", (key,)).fetchone()
                        if not (why or call and call["outcome"] == "file" and CLASSES.get(call["kind"]) == cls):
                            cls, why, msgid = "", "trial", ""  # only by the trial's own sure call
                        rows.append((key, cls, why, msgid, day))
                self.ledger.set_meta(M_TRIES, json.dumps(tries) if tries else "", db)
                n = self._keep(db, rows)
        # A look that needed no search shows only that the line works, not that All Mail or a search does.
        searched = any(row[2] in ("", "thread", "wrote", "moved") for row in out.rows)
        was = self._json(M_STUCK).get("why")
        if out.error:
            self._note(out.error)
        elif searched:
            self._note("")
        elif out.unclear or was == UNCLEAR:  # an odd email settled at MAX_TRIES ends its incident
            self._note(UNCLEAR if any(v[1] == UNCLEAR for v in self._tries().values()) else "")
        else:  # All Mail or its searches stay open, and can last, until a search goes through
            self._note(was if was in (HIDDEN, SEARCH) else "")
        error = out.error or (UNCLEAR if out.unclear else "")
        if n or error:
            log.info("mail keeper: looked at %d%s", n, f"; stopped: {error}" if error else "")
            self.ledger.event("mail_kept", {"looked": n, "error": error})

    def daily_line(self) -> None:
        """Once he has today's digest (Cain may hold it for his morning message): a count of what it would have
        filed the day before."""
        today, meta, at = self._today(), self.ledger.get_meta, self.ledger.meta_time("last_digest_at")
        if (self.chat_id is None or self._mode() != "shadow" or meta(M_LINE) == today.isoformat()
                or meta("digest_held_at") or meta("last_digest_sent") != "yes"
                or at is None or at.astimezone(ZoneInfo(self.tz)).date() != today):
            return
        with self.ledger.tx() as db:
            rows = db.execute("SELECT cls, COUNT(*) AS n FROM mail_keeper WHERE state='would' AND day=?"
                              " GROUP BY cls ORDER BY n DESC, cls",
                              ((today - timedelta(days=1)).isoformat(),)).fetchall()
            if rows:
                self.ledger.enqueue(chat_id=self.chat_id, kind="reply", db=db, text=render.fit(
                    f"Would have filed {sum(r['n'] for r in rows)} yesterday ("
                    + ", ".join(f"{r['cls']} {r['n']}" for r in rows) + ")."))
            self.ledger.set_meta(M_LINE, today.isoformat(), db)

    def _stuck(self) -> str:
        s = self._json(M_STUCK)
        if not s or s["why"] == UNCLEAR and "lasted" not in s:
            return ""  # one odd email: the count says it
        return ("Mail filing (watching only) hasn't been able to look since "
                f"{render.since_words(datetime.fromisoformat(s['since']), self.ledger.now(), self.tz)}: "
                f"{STUCK.get(s['why'], WORDS['unexpected'])}.")

    def digest_line(self) -> str:
        """Said once: in the first digest after it has lasted."""
        lasted, said = self._json(M_STUCK).get("lasted", ""), self.ledger.get_meta("last_digest_at") or ""
        return self._stuck() if self._mode() != "off" and lasted > said else ""

    def status(self) -> dict:
        """For the status page: counts of the judged mail that came today, and what stops its looks."""
        return {"mode": self._mode(), "stuck": self._stuck(), "today": {r["k"]: r["n"] for r in self.ledger.db.execute(
            "SELECT CASE why WHEN 'unclear' THEN why ELSE state END AS k, COUNT(*) AS n FROM mail_keeper"
            " WHERE day=? GROUP BY k", (self._today().isoformat(),))}}

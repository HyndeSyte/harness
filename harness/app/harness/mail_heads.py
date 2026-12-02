"""A heads-up when a new message lands on the mail thread an appointment was written from (0.25.0).

A date from his mail that Harness wrote onto his Gmail calendar keeps a link to the very mail it was
written from (mail_links.py): its Message-ID and the calendar event's id. Here that exact mail is found
in All Mail: a well-formed Message-ID, searched with Gmail's rfc822msgid, and the found message's own
Message-ID header equal to it. The first find also needs its From to give the address the date was read
from (both sides read as an address), and its Date to be the one the mail-date read saw when the write
kept it; exactly one message may match, or there is no link. It keeps Gmail's own id for that message
(X-GM-MSGID), its thread, From and Date: any later find must be that very message. Never a look-alike: a
Message-ID found on two threads makes no link, and neither does his own mail (from his address, or with
Gmail's Sent label, as an alias's is), unless it is his forward of the source.

Every message is known by its X-GM-MSGID, which no UIDVALIDITY changes: what was shown, what is waiting
to be shown, and what was on the thread before the link was found. Then, each read interval
(mail_dates.READ_EVERY), only that thread is read, and only past its marker (All Mail UIDs within one
UIDVALIDITY). A rebuilt All Mail reads the whole thread again and goes by those ids, so no UID order is
assumed. Drafts (the Draft flag or label) are dropped. No other mail is fetched, and nothing here calls
a model: there is no judgement of what a message means. An answer from Gmail that leaves out any part
of a message asked for is a failed read, never a skip: the marker stays behind it.

Each new message on a linked thread whose event is still ahead is one heads-up card through the usual
card path (the outbox): the appointment's name, date and time; who wrote ("you" only when Gmail labels
the message Sent, else the sender's address); and the message's own first lines, quoted history left
out, every part of it inert (no mention). Its two buttons are Take it off, which makes a removal of
exactly that event id, offered on the normal Approve card (controller._mail_head_remove), and Leave it.
A move stays something he asks for in words.

Nothing is withdrawn, replaced or consumed without being shown: a link's marker never moves past a
message whose card or plain line isn't posted, nor past a message a pass read but didn't queue, and a
card the outbox gave up on is made again from what was kept of it. Only a deterministic refusal (the
chat answering 4xx, never a transport or timeout death) counts toward GIVE_UP; one refused that often
becomes one plain line naming the appointment and who wrote, tracked like a card and sent again until it
posts. A message whose outbox row is missing is made again, never skipped; one that can't be queued at
all stays unread. A linked thread with no whole read for a day gets one plain note, naming the
appointment, once per outage. An Undo of a take-off brings its link back, with all it knew.
"""
from __future__ import annotations

import email
import email.policy
import html
import imaplib
import json
import logging
import re
from concurrent.futures import Executor, Future
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Callable
from zoneinfo import ZoneInfo

from . import choices, mail_links, render
from .ledger import Ledger, iso
from .mail_dates import (ASK_TTL_S, HOST, MAX_BYTES, PORT, READ_EVERY, Found, Mailbox, _clock, failure,
                         title as note_title)

log = logging.getLogger(__name__)

NOTE_AFTER = timedelta(days=1)        # a linked thread unread this long: one plain note
LINES = 4                             # a message's own first lines on its card
LINE_CHARS = 300                      # of those lines together
MAX_NEW = 20                          # new messages read on one thread in one pass; the rest the next
MAX_HEADS = 200                       # headers looked at on one thread in one pass; the rest the next
GIVE_UP = 3                           # a card the chat refused this often: one plain line instead
_REFUSAL = re.compile(r"^(?:chat|discord) (\d{3}):")    # the outbox's last_error for a refusal (ChatError)
_HHMM = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")
_ON_WROTE = re.compile(r"(?i)^\s*On\b.*\bwrote:\s*$")
_ON = re.compile(r"(?i)^\s*On\b")
_WROTE_END = re.compile(r"(?i)\bwrote:\s*$")
_ORIGINAL = re.compile(r"(?i)^\s*-{2,}\s*Original Message\s*-{2,}\s*$")
_FROM = re.compile(r"(?i)^\s*\*?From:\*?\s")
_SENT = re.compile(r"(?i)^\s*\*?(Sent|Date):\*?\s")
_RULE = re.compile(r"^\s*_{8,}\s*$")
_BLOCK = re.compile(r"(?is)<blockquote\b.*?</blockquote>")
_BREAK = re.compile(r"(?i)<br\s*/?>|</(p|div|li|tr|h[1-6])>")
_TAG = re.compile(r"<[^>]+>")


# -- a message's own words ---------------------------------------------------------------

def body_text(raw: bytes) -> str:
    """A message's text with its lines kept (the plain part first; HTML made plain, quoted blocks out)."""
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    part = msg.get_body(preferencelist=("plain", "html"))
    if part is None:
        return ""
    try:
        body = part.get_content()
    except (LookupError, ValueError, AttributeError):
        return ""
    if part.get_content_type() == "text/html":
        body = re.sub(r"(?is)<(script|style).*?</\1>", " ", body)
        body = _BLOCK.sub("\n", body)
        body = html.unescape(_TAG.sub(" ", _BREAK.sub("\n", body)))
    return body[:20_000]


def own_lines(text: str, most: int = LINES) -> list[str]:
    """The message's own first lines: quoted history left out ("> " lines, from "On ... wrote:" on, from
    "-----Original Message-----" on, and from a "From: ... Sent: ..." block on), blank lines dropped."""
    lines = (text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] = []
    for i, line in enumerate(lines):
        s = line.strip()
        if s.startswith(">"):
            continue
        if _ON_WROTE.match(s) or (_ON.match(s) and i + 1 < len(lines) and _WROTE_END.search(lines[i + 1])):
            break
        if _ORIGINAL.match(s):
            break
        if _FROM.match(s) and any(_SENT.match(x) for x in lines[i + 1:i + 4]):
            break
        if not s or _RULE.match(s):
            continue
        out.append(" ".join(s.split()))
    return out[:most]


# -- Gmail's answers, read whole -----------------------------------------------------------

class Partial(OSError):
    """Gmail's answer for a message asked for was missing a part, or didn't agree with what was asked: a
    failed read of that message (from it on, nothing counts as read), never a skip."""

    def __init__(self, uid: int):
        super().__init__("partial")
        self.uid = uid


_TOKEN = re.compile(rb'\s*(?:(?P<open>\()|(?P<close>\))|"(?P<quoted>(?:[^"\\]|\\.)*)"'
                    rb'|\x00(?P<lit>\d+)\x00|(?P<atom>(?:[^\s()"\[\]\x00]|\[[^\]\x00]*\])+))', re.S)


def _stream(data) -> tuple[bytes, list[bytes]]:
    """imaplib's answer as one line, each literal standing in as \\0N\\0 (its bytes kept apart)."""
    text, lits = [], []
    for item in data or []:
        if isinstance(item, tuple):
            head = item[0] if isinstance(item[0], bytes) else str(item[0] or "").encode()
            text.append(re.sub(rb"\{\d+\}\s*$", b"", head))
            text.append(b" \x00%d\x00 " % len(lits))
            lits.append(item[1] if isinstance(item[1], bytes) else str(item[1] or "").encode())
        elif isinstance(item, (bytes, str)):
            text.append(item if isinstance(item, bytes) else item.encode())
            text.append(b" ")
    return b"".join(text), lits


def _parse(line: bytes, lits: list[bytes], pos: int = 0, depth: int = 0):
    """One value at `pos`: a list, a quoted string (unescaped), a literal (bytes) or an atom. (value, end);
    (None, pos) when there is none, or a list is never closed."""
    m = _TOKEN.match(line, pos)
    if m is None or depth > 8:
        return None, pos
    if m.group("open"):
        out, at = [], m.end()
        while True:
            c = _TOKEN.match(line, at)
            if c is None:
                return None, pos                   # never closed: not a whole answer
            if c.group("close"):
                return out, c.end()
            v, nxt = _parse(line, lits, at, depth + 1)
            if v is None and nxt == at:
                return None, pos
            out.append(v)
            at = nxt
    if m.group("quoted") is not None:
        return re.sub(rb"\\(.)", rb"\1", m.group("quoted")).decode("utf-8", "replace"), m.end()
    if m.group("lit") is not None:
        n = int(m.group("lit"))
        return (lits[n] if n < len(lits) else None), m.end()
    if m.group("atom") is not None:
        a = m.group("atom").decode("utf-8", "replace")
        return (None if a.upper() == "NIL" else a), m.end()
    return None, pos                               # a stray close


def fetched(data) -> dict[int, dict]:
    """A UID FETCH's answer, each message's items by name (upper case), by UID. A message whose answer isn't
    a whole list, or carries no UID, isn't in it (so it's missing, never guessed)."""
    line, lits = _stream(data)
    out: dict[int, dict] = {}
    pos = 0
    while pos < len(line):
        seq, nxt = _parse(line, lits, pos)
        if seq is None or nxt == pos:
            break
        pos = nxt
        if not isinstance(seq, str):
            continue
        items, nxt = _parse(line, lits, pos)
        if not isinstance(items, list):
            break
        pos = nxt
        got = {}
        for i in range(0, len(items) - 1, 2):
            if isinstance(items[i], str):
                got[items[i].upper()] = items[i + 1]
        uid = got.get("UID")
        if isinstance(uid, str) and uid.isdigit():
            out.setdefault(int(uid), {}).update(got)
    return out


def _labels(value) -> list[str]:
    """X-GM-LABELS as Gmail gives it: an IMAP list of atoms and quoted strings, each label whole."""
    if not isinstance(value, list):
        return []
    return [v.decode("utf-8", "replace") if isinstance(v, bytes) else str(v) for v in value if v is not None]


def _system(labels: list[str], name: str) -> bool:
    """Whether Gmail's system label `name` (\\Sent, \\Draft) is one of them, whole: a label of his own
    whose name only contains it is not."""
    return any(x.casefold() == name.casefold() for x in labels)


# -- All Mail, read only -----------------------------------------------------------------

@dataclass
class Head:
    uid: int
    gmid: str                              # Gmail's own id for the message (X-GM-MSGID), in any UIDVALIDITY
    msgid: str
    sender: str
    subject: str
    thread: str = ""                       # Gmail's X-GM-THRID, as IMAP gives it (decimal)
    draft: bool = False                    # the Draft flag, or Gmail's Draft label
    sent_label: bool = False               # Gmail's Sent label: his own mail, really sent
    date: str = ""                         # its Date header, as written


def _quote(folder: str) -> str:
    if re.fullmatch(r"[A-Za-z0-9_./-]+", folder):
        return folder
    return '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'


_HEAD_ITEMS = "(UID FLAGS X-GM-MSGID X-GM-THRID X-GM-LABELS BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)])"


class AllMail(Mailbox):
    """One read-only look at Gmail's All Mail (by its special-use flag; its name differs by language).
    Built per pass and closed after. Every fetch is a PEEK."""

    def __init__(self, address: str, password: str, connect: Callable | None = None):
        super().__init__(address, password, connect or (lambda: imaplib.IMAP4_SSL(HOST, PORT, timeout=30)))
        self.folder = "[Gmail]/All Mail"
        self.imap = None

    def _open(self) -> None:
        if self.imap is not None:
            return
        self.imap = self.connect()
        self.imap.login(self.address, self.password)
        self.folder = self._all_mail()
        typ, _ = self.imap.select(_quote(self.folder), readonly=True)
        if typ != "OK":
            raise OSError("all mail")

    def _all_mail(self) -> str:
        try:
            typ, data = self.imap.list('""', "*")
        except (imaplib.IMAP4.error, AttributeError):
            typ, data = "NO", []
        for line in data or []:
            raw = line.decode("utf-8", "replace") if isinstance(line, bytes) else str(line or "")
            m = re.match(r'\((?P<flags>[^)]*)\)\s+(?:"[^"]*"|NIL)\s+(?P<name>.+)$', raw)
            if typ == "OK" and m and "\\all" in m.group("flags").casefold():
                return m.group("name").strip().strip('"')
        return "[Gmail]/All Mail"

    def validity(self) -> str:
        self._open()
        typ, data = self.imap.status(_quote(self.folder), "(UIDVALIDITY)")
        m = re.search(rb"UIDVALIDITY (\d+)", data[0] if data else b"")
        if typ != "OK" or not m:
            raise OSError("status")
        return m.group(1).decode()

    def _search(self, *criteria: str) -> list[int]:
        typ, data = self.imap.uid("SEARCH", None, *criteria)
        if typ != "OK":
            raise OSError("search")
        return sorted(int(x) for x in b" ".join(d for d in data or [] if isinstance(d, bytes)).split()
                      if x.isdigit())

    def locate(self, message_id: str) -> list[Head]:
        """Every message in All Mail whose own Message-ID header is exactly this one, found by Gmail's
        rfc822msgid search, with its headers, Gmail id and thread. A well-formed Message-ID only."""
        self._open()
        if not mail_links.safe_msgid(message_id):
            return []
        uids = self._search("X-GM-RAW", f'"rfc822msgid:{message_id[1:-1]}"')
        heads, missing = self._heads(uids)
        if missing:
            raise Partial(min(missing))
        return [h for h in heads if h.msgid == message_id]

    def thread(self, thread: str, last_uid: int, most: int = MAX_HEADS) -> tuple[list[Head], int | None]:
        """The messages of one thread above `last_uid`, oldest first, with their headers: up to the first
        one whose answer wasn't whole, and that one's UID (None when all were)."""
        self._open()
        if not thread.isdigit():
            return [], None
        uids = [u for u in self._search(f"UID {last_uid + 1}:*", "X-GM-THRID", thread) if u > last_uid][:most]
        heads, missing = self._heads(uids)
        bad = set(missing) | {h.uid for h in heads if h.thread != thread}
        stop = min(bad) if bad else None
        return [h for h in heads if stop is None or h.uid < stop], stop

    def text(self, uid: int) -> str:
        typ, data = self.imap.uid("FETCH", str(uid), f"(UID BODY.PEEK[]<0.{MAX_BYTES}>)")
        if typ != "OK":
            raise OSError("fetch")
        got = fetched(data).get(uid, {})
        raw = next((v for k, v in got.items() if k.startswith("BODY[]")), None)
        if not isinstance(raw, bytes):
            raise Partial(uid)                     # an OK with no body in it: not read
        return body_text(raw)

    def _heads(self, uids: list[int]) -> tuple[list[Head], list[int]]:
        """Each UID's headers, and the UIDs whose answer wasn't whole: no UID, Gmail id, thread id, flags,
        labels or header block."""
        out, missing = [], []
        for chunk in range(0, len(uids), 50):
            part = uids[chunk:chunk + 50]
            if not part:
                continue
            typ, data = self.imap.uid("FETCH", ",".join(map(str, part)), _HEAD_ITEMS)
            if typ != "OK":
                raise OSError("fetch")
            got = fetched(data)
            for uid in part:
                g = got.get(uid, {})
                gmid, thread, flags = g.get("X-GM-MSGID"), g.get("X-GM-THRID"), g.get("FLAGS")
                labels = g.get("X-GM-LABELS")
                head = next((v for k, v in g.items() if k.startswith("BODY[HEADER")), None)
                if isinstance(head, str):
                    head = head.encode()
                if not (isinstance(gmid, str) and gmid.isdigit() and isinstance(thread, str) and thread.isdigit()
                        and isinstance(flags, list) and isinstance(labels, list) and isinstance(head, bytes)):
                    missing.append(uid)
                    continue
                h = email.message_from_bytes(head, policy=email.policy.default)
                names = _labels(labels)
                draft = _system([str(f) for f in flags if f is not None], "\\Draft") or _system(names, "\\Draft")
                out.append(Head(uid, gmid, str(h.get("Message-ID", "")).strip(), str(h.get("From", "")),
                                str(h.get("Subject", "")), thread, draft, _system(names, "\\Sent"),
                                str(h.get("Date", "")).strip()))
        return sorted(out, key=lambda x: x.uid), missing

    def close(self) -> None:
        imap, self.imap = self.imap, None
        if imap is None:
            return
        try:
            imap.logout()
        except Exception:
            pass


# -- one pass, in a worker ---------------------------------------------------------------

@dataclass
class Link:
    """A link as the ledger holds it, for the worker: nothing in the worker reads the ledger."""
    key: str
    source_msgid: str
    thread: str
    validity: str
    last_uid: int
    known: frozenset                       # Gmail ids of every message it has a row for (shown, waiting, before)
    source_gmid: str = ""                  # once found: that very message, by Gmail's id, From and Date
    source_from: str = ""
    source_date: str = ""
    sender: str = ""                       # who the date was read from (mail_dates.sender), for the first find
    read_date: str = ""                    # the Date the mail-date read saw on it, when the write kept it
    origin: str = ""                       # the UIDVALIDITY it was first found in
    source_uid: int = 0                    # its UID there


@dataclass
class New:
    uid: int
    gmid: str
    msgid: str
    who: str                               # "you", or the sender's address
    lines: list[str]


@dataclass
class LinkRead:
    key: str
    ok: bool = True                        # its thread was read (whole, unless short)
    short: bool = False                    # a message's answer wasn't whole: read only up to it
    never: str = ""                        # why it can never be a link (then nothing else here counts)
    anchor: Head | None = None             # its source, found in this UIDVALIDITY
    read_to: int = 0                       # the newest UID read on its thread, in order, with nothing left out
    new: list = field(default_factory=list)
    before: list = field(default_factory=list)   # (gmid, uid) there before the link was found
    seen: dict = field(default_factory=dict)     # gmid -> uid of messages it knows, where they are now


@dataclass
class Pass:
    validity: str = ""
    reads: list = field(default_factory=list)
    error: str = ""
    why: str = ""


def _source(box: AllMail, link: Link, owner: str, r: LinkRead) -> Head | None:
    """The link's source in this UIDVALIDITY, or None (r says why)."""
    found = [h for h in box.locate(link.source_msgid) if not h.draft]
    if not found:
        r.ok = False                               # not in All Mail (yet): tried again next pass
        return None
    if len({h.thread for h in found}) != 1:
        r.never = "threads"
        return None
    if link.source_gmid:                           # found before: only that very message
        src = next((h for h in found if h.gmid == link.source_gmid), None)
        if src is None or src.thread != link.thread or src.sender != link.source_from \
                or src.date != link.source_date:
            r.never = "other"
            return None
        return src
    # The first find (round 2): from the address the date was read from, both read as an address, and with
    # the Date the mail-date read saw when the write kept it. Exactly one such message, or no link.
    exact = [h for h in found
             if (link.sender in ("", "-") or mail_links.same_sender(h.sender, link.sender))
             and (not link.read_date or mail_links.same_date(h.date, link.read_date))]
    if len(exact) != 1:
        r.never = "many" if exact else "other"     # two that match, or none from whom it was read
        return None
    src = exact[0]
    sender = mail_links.sender_address(src.sender)
    if ((owner and sender == owner) or src.sent_label) and not mail_links.forwarded(src.subject):
        r.never = "own"
        return None
    return src


def read_links(box: AllMail, links: list[Link], owner: str) -> Pass:
    """Each link's thread, read past its marker. A link not yet found in this UIDVALIDITY is first found
    by its source's Message-ID (_source), and then its whole thread is read again, by Gmail's ids."""
    p = Pass()
    try:
        p.validity = box.validity()
        for link in links:
            r = LinkRead(link.key)
            p.reads.append(r)
            thread, last = link.thread, link.last_uid
            origin, source_uid, source_gmid = link.origin, link.source_uid, link.source_gmid
            try:
                if link.validity != p.validity or not thread:
                    src = _source(box, link, owner, r)
                    if src is None:
                        continue
                    r.anchor = src
                    thread, last, source_gmid = src.thread, 0, src.gmid
                    if not origin:
                        origin, source_uid = p.validity, src.uid
                r.read_to = last
                heads, stop = box.thread(thread, last)
                for h in heads:
                    if len(r.new) >= MAX_NEW:
                        break                            # the rest next pass
                    if h.gmid == source_gmid or h.gmid in link.known:
                        r.seen[h.gmid] = h.uid
                    elif origin == p.validity and h.uid <= source_uid:
                        r.before.append((h.gmid, h.uid))
                    elif not h.draft:
                        try:
                            lines = own_lines(box.text(h.uid))
                        except Partial:
                            stop = h.uid
                            break
                        who = "you" if h.sent_label else (mail_links.sender_address(h.sender) or "someone")
                        r.new.append(New(h.uid, h.gmid, h.msgid, who, lines))
                    r.read_to = h.uid
                if stop is not None:
                    r.short, r.read_to = True, min(r.read_to, stop - 1)
            except (OSError, imaplib.IMAP4.error, EOFError) as e:
                if isinstance(e, (imaplib.IMAP4.abort, EOFError)):
                    raise                                # the line dropped: the whole pass failed
                r.ok, r.anchor, r.new, r.before, r.seen = False, None, [], [], {}
        return p
    except (OSError, imaplib.IMAP4.error, EOFError) as e:
        p.error, p.reads = failure(e), []
        return p
    except Exception as e:
        p.error, p.why, p.reads = "unexpected", type(e).__name__, []
        return p
    finally:
        box.close()


class NotQueued(RuntimeError):
    """The outbox gave no id for a card or line: the transaction it was in fails, so nothing moves."""


def refused(last_error: str | None) -> bool:
    """An outbox death that is the chat's own deterministic refusal (a 4xx answer other than a timeout or a
    rate limit), as outbox._failed records it. A transport or timeout death (7 days unsent, never confirmed,
    a 5xx, no answer) isn't one: sending again may well work."""
    m = _REFUSAL.match(last_error or "")
    return bool(m) and 400 <= int(m.group(1)) < 500 and int(m.group(1)) not in (408, 429)


def _clip(text: str, limit: int) -> str:
    """Plain text, cut to `limit` characters with an ellipsis, before anything is escaped (so no entity is
    ever cut)."""
    return text if len(text) <= limit else text[:limit - 1].rstrip(" ,;:") + "…"


# -- on the main thread ------------------------------------------------------------------

class MailHeads:
    def __init__(self, ledger: Ledger, executor: Executor, *, address: Callable[[], str | None],
                 password: Callable[[], str], tz: str, mailbox: Callable[[str, str], AllMail] = AllMail):
        self.ledger = ledger
        self.executor = executor
        self.address = address
        self.password = password
        self.tz = tz
        self.mailbox = mailbox
        self.chat_id: int | None = None
        self._future: Future | None = None
        self._started = ""                         # when the pass in _future was started
        self._failed_kind = ""
        self._retry_at: dict[tuple, datetime] = {}
        self._note_at: datetime | None = None     # a refused note: not queued again before this
        self._bugs: set = set()
        # The removal of exactly one event, on the normal Approve card (controller._mail_head_remove):
        # (the request's id, "") once its card is offered; (None, "") to try again next pass; ("", words)
        # when it can't be offered, with why.
        self.remove: Callable[[dict], tuple] | None = None

    def bind(self, owner: int) -> None:
        self.chat_id = owner

    def configured(self) -> bool:
        return bool(self.password() and self.address())

    def _now_local(self) -> datetime:
        return self.ledger.now().astimezone(ZoneInfo(self.tz))

    def _ahead(self, row) -> bool:
        """Its event is still ahead: a later day, or today at a time not yet come (or all day today)."""
        now = self._now_local()
        day = date.fromisoformat(row["day"])
        if day != now.date():
            return day > now.date()
        at = row["at"] if row["at"] and _HHMM.fullmatch(row["at"]) else ""
        if not at:
            return True
        h, m = (int(x) for x in at.split(":"))
        return datetime.combine(day, time(h, m), ZoneInfo(self.tz)) > now

    def _links(self, db=None, states=("new", "live")) -> list:
        """Each link whose event is on his calendar and ahead."""
        rows = (db or self.ledger.db).execute(
            "SELECT l.*, d.event_id AS dev, d.what, d.day, d.kind, d.at, d.sender FROM mail_links l"
            " JOIN mail_dates d ON d.key=l.event_key"
            f" WHERE l.state IN ({','.join('?' * len(states))}) AND d.state='live'"
            " ORDER BY d.day, l.created_at", states).fetchall()
        return [r for r in rows if self._ahead(r)]

    @staticmethod
    def named(row) -> str:
        day = date.fromisoformat(row["day"])
        at = row["at"] if row["at"] and _HHMM.fullmatch(row["at"]) else ""
        return f"{note_title(Found(row['what'], day, row['kind']))}, {day:%a %b} {day.day}{_clock(at)}"

    @classmethod
    def said(cls, row) -> str:
        """The appointment, as a card shows it: mail-derived, so inert and escaped."""
        return render.escape(render.inert(cls.named(row)))

    def _follow(self) -> None:
        """A link follows its event: the event id the mail-date path holds for its entry now."""
        with self.ledger.tx() as db:
            for r in db.execute("SELECT l.event_key, d.event_id FROM mail_links l JOIN mail_dates d"
                                " ON d.key=l.event_key WHERE d.event_id<>l.event_id").fetchall():
                db.execute("UPDATE mail_links SET event_id=? WHERE event_key=?", (r["event_id"], r["event_key"]))
                log.info("mail heads: a link follows its event to a new id")

    # -- each tick ------------------------------------------------------------------------
    def run(self, *, paused: bool) -> None:
        if self.chat_id is None:
            return                                 # nowhere to show a card yet: nothing read, nothing moved
        try:
            self._follow()
            self._collect()
            self._settle()
            if paused:
                return                             # nothing offered, nothing read, while paused
            self._take_offs()
            self._note_unread()
            if self.configured() and self._future is None and self._due():
                self._start()
        except Exception as e:                     # a bug here is a record, never a stopped loop
            log.warning("mail heads failed: %s", type(e).__name__)
            self.ledger.event("mail_heads_failed", {"error": type(e).__name__})

    def _due(self) -> bool:
        if not self._links():
            return False                           # nothing linked and ahead: nothing is read
        last = self.ledger.meta_time("mail_heads_read_at")
        return last is None or self.ledger.now() - last >= READ_EVERY

    def _start(self) -> None:
        self._started = iso(self.ledger.now())
        with self.ledger.tx() as db:
            self.ledger.set_meta("mail_heads_read_at", self._started, db)
        links = []
        for r in self._links():
            known = frozenset(x["gmid"] for x in self.ledger.db.execute(
                "SELECT gmid FROM mail_heads WHERE event_key=?", (r["event_key"],)))
            links.append(Link(r["event_key"], r["source_msgid"], r["thread"], r["validity"],
                              int(r["last_uid"] or 0), known, r["source_gmid"], r["source_from"],
                              r["source_date"], (r["sender"] or "").strip(), r["read_date"] or "",
                              r["origin"], int(r["source_uid"] or 0)))
        owner = (self.address() or "").strip().casefold()
        self._future = self.executor.submit(read_links, self.mailbox(self.address(), self.password()),
                                            links, owner)

    def _row(self, db, key: str):
        return db.execute("SELECT l.*, d.what, d.day, d.kind, d.at, d.state AS dstate FROM mail_links l"
                          " JOIN mail_dates d ON d.key=l.event_key WHERE l.event_key=?", (key,)).fetchone()

    def _collect(self) -> None:
        if self._future is None or not self._future.done():
            return
        fut, self._future = self._future, None
        try:
            p: Pass = fut.result()
        except Exception as e:
            p = Pass(error="unexpected", why=type(e).__name__)
        now = iso(self.ledger.now())
        if p.error:
            if p.error != self._failed_kind:
                log.warning("mail heads: read failed: %s%s", p.error, f" ({p.why})" if p.why else "")
                self._failed_kind = p.error
            with self.ledger.tx() as db:           # every linked thread went unread this pass
                self.ledger.event("mail_heads_failed", {"error": p.error}, db=db)
            return
        self._failed_kind = ""
        cards = 0
        for r in p.reads:
            try:
                cards += self._collect_one(p, r, now)
            except NotQueued:                      # rolled back whole: its messages stay unread, read again
                log.warning("mail heads: a card couldn't be queued; its messages stay unread")
        with self.ledger.tx() as db:
            self.ledger.event("mail_heads_read", {"links": len(p.reads), "cards": cards}, db=db)

    def _collect_one(self, p: Pass, r: LinkRead, now: str) -> int:
        """One link's read, in one transaction: its cards queued and its marker moved together, or neither.
        The marker goes only through what was queued: a reply this pass read but didn't queue (its event no
        longer live or ahead just now) stays past it, read again next time."""
        cards = 0
        with self.ledger.tx() as db:
            if not r.ok:
                return 0                           # unread: its last whole read stays as it was
            if r.never:
                db.execute("UPDATE mail_links SET state='none' WHERE event_key=?", (r.key,))
                log.warning("mail heads: a written date's mail can't be linked (%s)", r.never)
                return 0
            if r.anchor is not None:
                a = r.anchor
                db.execute("UPDATE mail_links SET state='live', thread=?, validity=?, source_uid=?,"
                           " source_gmid=?, source_from=?, source_date=?, origin=CASE WHEN origin=''"
                           " THEN ? ELSE origin END, last_uid=0, read_uid=0 WHERE event_key=?",
                           (a.thread, p.validity, a.uid, a.gmid, a.sender, a.date, p.validity, r.key))
            row = self._row(db, r.key)
            if row is None or row["validity"] != p.validity:
                return 0
            for gmid, uid in r.before:
                db.execute("INSERT OR IGNORE INTO mail_heads(event_key, gmid, validity, uid, state, created_at)"
                           " VALUES(?,?,?,?,'before',?)", (r.key, gmid, p.validity, uid, now))
            for gmid, uid in r.seen.items():   # where a message it knows is now (a rebuilt All Mail)
                db.execute("UPDATE mail_heads SET validity=?, uid=? WHERE event_key=? AND gmid=?",
                           (p.validity, uid, r.key, gmid))
            if not r.short:                    # a whole read, as of when it began
                db.execute("UPDATE mail_links SET read_at=?, noted=0, note_out=NULL WHERE event_key=?",
                           (self._started or now, r.key))
            upto = r.read_to
            for n in r.new:
                if row["state"] != "live" or row["dstate"] != "live" or not self._ahead(row):
                    upto = min(upto, n.uid - 1)   # not queued: read again from it, once it's back
                    break
                had = db.execute("SELECT 1 FROM mail_heads WHERE event_key=? AND gmid=?",
                                 (r.key, n.gmid)).fetchone()
                if had is not None:
                    continue
                oid = self._card(db, row, n.gmid, n.who, n.lines)
                db.execute("INSERT INTO mail_heads(event_key, gmid, validity, uid, msgid, who, lines, outbox_id,"
                           " created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                           (r.key, n.gmid, p.validity, n.uid, n.msgid, n.who, json.dumps(n.lines), oid, now))
                cards += 1
            db.execute("UPDATE mail_links SET read_uid=MAX(read_uid, ?) WHERE event_key=?", (upto, r.key))
            self._mark(db, r.key)
        return cards

    def _card(self, db, row, gmid: str, who: str, lines: list[str]) -> int:
        """One heads-up card, queued on the outbox: what it's about, who wrote, and the message's own words.
        Every part from mail is inert and escaped, cut (as plain text) before it's escaped."""
        said = render.escape(render.inert(_clip("\n".join(lines), LINE_CHARS))) if lines else ""
        text = (f"<b>New mail about {self.said(row)}</b>\n"
                f"From: {render.escape(render.inert(who))}\n"
                + (f"<i>{said}</i>\n" if said else "<i>(no words of its own)</i>\n")
                + "Nothing on your calendar changed. Take it off asks for your Approve first. "
                  "To move it, tell me in words.")
        target = f"{row['event_key']}|{gmid}"
        off = choices.mint(self.ledger, kind="mail_heads_take_off", target=target, chat_id=self.chat_id,
                           ttl_s=ASK_TTL_S, db=db)
        leave = choices.mint(self.ledger, kind="mail_heads_leave", target=target, chat_id=self.chat_id,
                             ttl_s=ASK_TTL_S, db=db)
        oid = self.ledger.enqueue(chat_id=self.chat_id, kind="reply", text=render.fit(text),
                                  buttons=[[("Take it off", choices.callback_data(off)),
                                            ("Leave it", choices.callback_data(leave))]],
                                  binds=[{"type": "choice", "nonce": off}, {"type": "choice", "nonce": leave}],
                                  db=db)
        if oid is None:
            raise NotQueued("card")                # its transaction fails: nothing about it moves
        return oid

    def _plain(self, db, row, who: str) -> int:
        """The card refused GIVE_UP times: one plain line, the appointment and who wrote, no words of it."""
        oid = self.ledger.enqueue(
            chat_id=self.chat_id, kind="reply", db=db,
            text=render.fit(f"New mail came about {self.said(row)}, from {render.escape(render.inert(who))}. "
                            "Its card couldn't be posted. Nothing on your calendar changed."))
        if oid is None:
            raise NotQueued("plain")
        return oid

    @staticmethod
    def _mark(db, key: str) -> None:
        """The link's marker: what's read, but never past a message whose card isn't posted yet."""
        r = db.execute("SELECT read_uid, validity FROM mail_links WHERE event_key=?", (key,)).fetchone()
        if r is None:
            return
        q = db.execute("SELECT MIN(uid) FROM mail_heads WHERE event_key=? AND validity=?"
                       " AND state IN ('queued','plain')",
                       (key, r["validity"])).fetchone()[0]
        mark = int(r["read_uid"] or 0) if q is None else min(int(r["read_uid"] or 0), int(q) - 1)
        db.execute("UPDATE mail_links SET last_uid=? WHERE event_key=?", (mark, key))

    def _settle(self) -> None:
        """Each card or plain line the outbox posted is seen. One it gave up on is made again from what was kept
        of it, in whatever UIDVALIDITY it was read; only a deterministic refusal of a card counts toward GIVE_UP,
        and after that many, one plain line, tracked the same way and sent again until it posts. A row whose
        outbox row is missing (none was kept, or it's gone) is made again the same way, never skipped. A removal
        he approved, once done, ends its link; his Undo of it brings the link back."""
        now = self.ledger.now()
        for h in self.ledger.db.execute(
                "SELECT h.*, o.id AS oid, o.state AS ostate, o.last_error AS oerr FROM mail_heads h"
                " LEFT JOIN outbox o ON o.id=h.outbox_id WHERE h.state IN ('queued','plain')").fetchall():
            ident = (h["event_key"], h["gmid"])
            if h["oid"] is not None and h["ostate"] not in ("sent", "dead", "dropped"):
                continue                           # still on its way (queued, or held while stopped)
            if h["oid"] is None and ident not in self._bugs:
                self._bugs.add(ident)
                log.warning("mail heads: a %s has no outbox row; made again", "card" if h["state"] == "queued"
                            else "plain line")
                self.ledger.event("mail_head_bug", {"outbox": h["outbox_id"]})
            if h["oid"] is not None and h["ostate"] != "sent" and h["state"] == "plain" \
                    and now < self._retry_at.get(("plain",) + ident, now):
                continue                           # a plain line refused just now: again a little later
            try:
                with self.ledger.tx() as db:
                    self._settle_one(db, h, ident)
            except NotQueued:                      # left as it was: tried again next pass
                log.warning("mail heads: a card couldn't be queued again; tried next pass")
        for h in self.ledger.db.execute("SELECT * FROM mail_heads WHERE answer='asked' AND job_id<>''").fetchall():
            job = self.ledger.job(h["job_id"])
            if job is not None and job["state"] == "executed":
                with self.ledger.tx() as db:
                    db.execute("UPDATE mail_links SET state='off' WHERE event_key=?", (h["event_key"],))
                    db.execute("UPDATE mail_heads SET answer='taken_off' WHERE event_key=? AND answer='asked'",
                               (h["event_key"],))
        self._undone()

    def _settle_one(self, db, h, ident: tuple) -> None:
        if h["oid"] is not None and h["ostate"] == "sent":
            db.execute("UPDATE mail_heads SET state=?, lines='' WHERE event_key=? AND gmid=?",
                       ("posted" if h["state"] == "queued" else "told", *ident))
            self._mark(db, h["event_key"])
            return
        missing = h["oid"] is None
        tries = int(h["tries"]) + (1 if not missing and h["state"] == "queued" and refused(h["oerr"]) else 0)
        row = self._row(db, h["event_key"])
        if row is None or row["dstate"] != "live" or not self._ahead(row):
            db.execute("UPDATE mail_heads SET state='gone', tries=?, lines='' WHERE event_key=? AND gmid=?",
                       (tries, *ident))
        elif h["state"] == "plain" or tries >= GIVE_UP:
            if h["state"] == "plain" and not missing and refused(h["oerr"]):
                self._retry_at[("plain",) + ident] = self.ledger.now() + READ_EVERY
            oid = self._plain(db, row, h["who"])
            db.execute("UPDATE mail_heads SET state='plain', tries=?, outbox_id=? WHERE event_key=? AND gmid=?",
                       (tries, oid, *ident))
            if h["state"] == "queued":
                log.warning("mail heads: a card was refused %d times; a plain line goes instead", tries)
        else:
            try:
                lines = [str(x) for x in json.loads(h["lines"] or "[]")]
            except ValueError:
                lines = []
            oid = self._card(db, row, h["gmid"], h["who"], lines)
            db.execute("UPDATE mail_heads SET tries=?, outbox_id=? WHERE event_key=? AND gmid=?", (tries, oid, *ident))
        self.ledger.event("mail_head_again", {"outbox": h["outbox_id"], "tries": tries,
                                              "refused": bool(not missing and refused(h["oerr"])),
                                              "missing": missing}, db=db)
        self._mark(db, h["event_key"])

    def _undone(self) -> None:
        """His Undo of a take-off put the appointment back (calendar_change's Undo, undo_state 'undone'): its
        link is live again, with its Gmail identity, its marker and every card it knew, and the event id the
        mail-date path holds for it (a Gmail Undo restores the same event)."""
        for r in self.ledger.db.execute(
                "SELECT DISTINCT h.event_key FROM mail_heads h JOIN mail_links l ON l.event_key=h.event_key"
                " JOIN calendar_changes c ON c.job_id=h.job_id"
                " WHERE h.answer='taken_off' AND l.state='off' AND c.undo_state='undone'").fetchall():
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_links SET state='live', event_id=COALESCE((SELECT event_id FROM mail_dates"
                           " WHERE key=?), event_id) WHERE event_key=? AND state='off'",
                           (r["event_key"], r["event_key"]))
                db.execute("UPDATE mail_heads SET answer='undone' WHERE event_key=? AND answer='taken_off'",
                           (r["event_key"],))
                self.ledger.event("mail_head_link_back", {}, db=db)
            log.info("mail heads: an Undo put an appointment back; its link is live again")

    # -- his taps ---------------------------------------------------------------------------
    def on_choice(self, kind: str, target: str) -> str:
        key, gmid = (target.split("|") + ["", ""])[:2]
        row = self.ledger.db.execute(
            "SELECT h.answer, d.what, d.day, d.kind, d.at FROM mail_heads h JOIN mail_dates d ON d.key=h.event_key"
            " WHERE h.event_key=? AND h.gmid=?", (key, gmid)).fetchone()
        if row is None:
            return "Nothing changed."
        named = self.said(row)
        if kind == "mail_heads_leave":
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_heads SET answer='left' WHERE event_key=? AND gmid=? AND answer=''",
                           (key, gmid))
            return f"Left as it is: {named}."
        if kind != "mail_heads_take_off":
            return "Nothing changed."
        with self.ledger.tx() as db:
            db.execute("UPDATE mail_heads SET answer='take_off' WHERE event_key=? AND gmid=? AND answer=''",
                       (key, gmid))
        return f"I'll show you the card to take off {named}. Nothing changes until you Approve it."

    def _take_offs(self) -> None:
        if self.remove is None or self.chat_id is None:
            return
        for h in self.ledger.db.execute(
                "SELECT h.*, d.event_id AS dev, d.what, d.day, d.kind, d.at, d.state AS dstate FROM mail_heads h"
                " JOIN mail_links l ON l.event_key=h.event_key JOIN mail_dates d ON d.key=h.event_key"
                " WHERE h.answer='take_off'").fetchall():
            ident = (h["event_key"], h["gmid"])
            if self.ledger.now() < self._retry_at.get(ident, datetime.min.replace(tzinfo=timezone.utc)):
                continue
            named = render.inert(self.named(h))    # mail-derived: inert wherever it's shown
            if h["dstate"] != "live" or not self._ahead(h):
                job, why = "", f"{named} isn't ahead on your calendar any more"
            else:
                day = date.fromisoformat(h["day"])
                job, why = self.remove({"event_id": h["dev"], "day": h["day"], "named": named,
                                        "title": note_title(Found(h["what"], day, h["kind"]))})
            if job is None:                        # couldn't be made now: again next pass
                self._retry_at[ident] = self.ledger.now() + READ_EVERY
                continue
            self._retry_at.pop(ident, None)
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_heads SET answer=?, job_id=? WHERE event_key=? AND gmid=?",
                           ("asked" if job else "cant", job or "", *ident))
                if not job:
                    self.ledger.enqueue(chat_id=self.chat_id, kind="reply", db=db,
                                        text=render.fit(f"Nothing changed: {render.escape(why)}."))

    # -- a thread that can't be read ------------------------------------------------------------
    def _note_unread(self) -> None:
        """A linked thread with no whole read for a day (mail down, or no password at all): one plain note,
        counted as given only once the outbox posted it; one refused is queued again later. Once per outage:
        a whole read starts it over."""
        if self.chat_id is None:
            return
        for r in self.ledger.db.execute("SELECT l.event_key, o.state AS ostate FROM mail_links l LEFT JOIN"
                                        " outbox o ON o.id=l.note_out WHERE l.note_out IS NOT NULL").fetchall():
            if r["ostate"] == "sent":
                with self.ledger.tx() as db:
                    db.execute("UPDATE mail_links SET noted=1, note_out=NULL WHERE event_key=?", (r["event_key"],))
            elif r["ostate"] in ("dead", "dropped", None):
                with self.ledger.tx() as db:
                    db.execute("UPDATE mail_links SET note_out=NULL WHERE event_key=?", (r["event_key"],))
                self._note_at = self.ledger.now() + READ_EVERY
        if self._note_at is not None and self.ledger.now() < self._note_at:
            return
        cutoff = self.ledger.now() - NOTE_AFTER
        due = [r for r in self._links() if not r["noted"] and r["note_out"] is None
               and datetime.fromisoformat(r["read_at"] or r["created_at"]) <= cutoff]
        if not due:
            return
        lines = "\n".join(self.said(r) for r in due)
        text = ("<b>I couldn't read the mail thread behind this for a day:</b>\n" if len(due) == 1 else
                "<b>I couldn't read the mail threads behind these for a day:</b>\n") + lines + \
               "\nSo new mail there isn't being shown to you yet. Nothing on your calendar changed."
        with self.ledger.tx() as db:
            oid = self.ledger.enqueue(chat_id=self.chat_id, kind="reply", text=render.fit(text), db=db)
            for r in due:
                db.execute("UPDATE mail_links SET note_out=? WHERE event_key=?", (oid, r["event_key"]))
            self.ledger.event("mail_heads_unread", {"links": len(due)}, db=db)

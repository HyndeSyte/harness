"""A heads-up when a new message lands on the mail thread an appointment was written from (0.25.0).

A date from his mail that Harness wrote onto his Gmail calendar keeps a link to the very mail it was
written from (mail_links.py): its Message-ID and the calendar event's id. Here that exact mail is found
in All Mail by its Message-ID, and its Gmail thread id and All Mail UID (within UIDVALIDITY) are kept.
Never a look-alike: a Message-ID found on two threads makes no link, and neither does his own mail,
unless it is his forward of the source.

Then, each read interval (mail_dates.READ_EVERY), only that thread is read, and only past its marker:
All Mail UIDs above the last one shown, within the same UIDVALIDITY. Drafts (the Draft flag or label)
are dropped. No other mail is fetched, and nothing here calls a model: there is no judgement of what a
message means.

Each new message on a linked thread whose event is still ahead is one heads-up card through the usual
card path (the outbox): the appointment's name, date and time; who wrote ("you" only when Gmail labels
the message Sent, else the sender's address); and the message's own first lines, quoted history left
out. Its two buttons are Take it off, which makes a removal of exactly that event id, offered on the
normal Approve card (controller._mail_head_remove), and Leave it. A move stays something he asks for in
words.

Nothing is withdrawn, replaced or consumed without being shown: a link's marker moves past a message
only once that message's card is posted (the outbox sent it); a card the outbox gave up on is made
again next pass. A UIDVALIDITY change finds the source again and reads on from it, and a message
already shown (by its Message-ID) is never shown twice. A linked thread that can't be read for a day
gets one plain note, naming the appointment.
"""
from __future__ import annotations

import email
import email.policy
import html
import imaplib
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


# -- All Mail, read only -----------------------------------------------------------------

@dataclass
class Head:
    uid: int
    msgid: str
    sender: str
    subject: str
    thread: str = ""                       # Gmail's X-GM-THRID, as IMAP gives it (decimal)
    draft: bool = False                    # the Draft flag, or Gmail's Draft label
    sent_label: bool = False               # Gmail's Sent label: his own mail, really sent


def _quote(folder: str) -> str:
    if re.fullmatch(r"[A-Za-z0-9_./-]+", folder):
        return folder
    return '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'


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

    def locate(self, message_id: str) -> list[Head]:
        """Every message in All Mail with exactly this Message-ID, with its headers and thread."""
        self._open()
        if not mail_links.safe_msgid(message_id):
            return []
        typ, data = self.imap.uid("SEARCH", None, f'HEADER Message-ID "{message_id}"')
        if typ != "OK":
            raise OSError("search")
        heads = self._heads(sorted(int(x) for x in (data[0] or b"").split()))
        return [h for h in heads if h.msgid == message_id]

    def after(self, thread: str, last_uid: int) -> list[Head]:
        """The messages of one thread above `last_uid`, oldest first, with their headers."""
        self._open()
        if not thread.isdigit():
            return []
        typ, data = self.imap.uid("SEARCH", None, f"UID {last_uid + 1}:*", "X-GM-THRID", thread)
        if typ != "OK":
            raise OSError("search")
        uids = sorted(int(x) for x in (data[0] or b"").split() if int(x) > last_uid)
        return self._heads(uids[:MAX_NEW])

    def text(self, uid: int) -> str:
        typ, data = self.imap.uid("FETCH", str(uid), f"(BODY.PEEK[]<0.{MAX_BYTES}>)")
        if typ != "OK":
            raise OSError("fetch")
        raw = next((x[1] for x in data if isinstance(x, tuple)), b"")
        return body_text(raw)

    def _heads(self, uids: list[int]) -> list[Head]:
        out = []
        for chunk in range(0, len(uids), 50):
            part = uids[chunk:chunk + 50]
            if not part:
                continue
            typ, data = self.imap.uid(
                "FETCH", ",".join(map(str, part)),
                "(UID FLAGS X-GM-THRID X-GM-LABELS BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID)])")
            if typ != "OK":
                raise OSError("fetch")
            for item in data:
                if not isinstance(item, tuple):
                    continue
                m = re.search(rb"UID (\d+)", item[0])
                if not m:
                    continue
                h = email.message_from_bytes(item[1], policy=email.policy.default)
                thread = re.search(rb"X-GM-THRID (\d+)", item[0])
                flags = re.search(rb"FLAGS \(([^)]*)\)", item[0])
                labels = re.search(rb"X-GM-LABELS \(([^)]*)\)", item[0])
                draft = bool((flags and re.search(rb"(?i)\\Draft\b", flags.group(1)))
                             or (labels and re.search(rb"(?i)\\+Draft\b", labels.group(1))))
                sent = bool(labels and re.search(rb"(?i)\\+Sent\b", labels.group(1)))
                out.append(Head(int(m.group(1)), str(h.get("Message-ID", "")).strip(), str(h.get("From", "")),
                                str(h.get("Subject", "")), thread.group(1).decode() if thread else "",
                                draft, sent))
        return sorted(out, key=lambda x: x.uid)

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
    shown: frozenset                       # Message-IDs already on a card for it


@dataclass
class New:
    uid: int
    msgid: str
    who: str                               # "you", or the sender's address
    lines: list[str]


@dataclass
class LinkRead:
    key: str
    ok: bool = True                        # its thread was read
    never: str = ""                        # why it can never be a link (then nothing else here counts)
    anchor: tuple | None = None            # (thread, source uid) found again in this UIDVALIDITY
    read_to: int = 0                       # the newest UID read on its thread
    new: list = field(default_factory=list)


@dataclass
class Pass:
    validity: str = ""
    reads: list = field(default_factory=list)
    error: str = ""
    why: str = ""


def read_links(box: AllMail, links: list[Link], owner: str) -> Pass:
    """Each link's thread, read past its marker. A link not yet found in this UIDVALIDITY is first found
    by its source's Message-ID: that exact mail, on one thread, not his own unless it's his forward."""
    p = Pass()
    try:
        p.validity = box.validity()
        for link in links:
            r = LinkRead(link.key)
            p.reads.append(r)
            thread, last = link.thread, link.last_uid
            try:
                if link.validity != p.validity or not thread:
                    found = [h for h in box.locate(link.source_msgid) if not h.draft]
                    threads = {h.thread for h in found if h.thread}
                    if not found:
                        r.ok = False                     # not in All Mail (yet): tried again next pass
                        continue
                    if len(threads) != 1:
                        r.never = "threads"
                        continue
                    src = found[0]
                    sender = mail_links.sender_address(src.sender)
                    if owner and sender == owner and not mail_links.forwarded(src.subject):
                        r.never = "own"
                        continue
                    thread, last = src.thread, src.uid
                    r.anchor = (thread, src.uid)
                r.read_to = last
                for h in box.after(thread, last):
                    r.read_to = max(r.read_to, h.uid)
                    if h.draft or h.thread != thread or h.msgid == link.source_msgid \
                            or (h.msgid and h.msgid in link.shown):
                        continue
                    who = "you" if h.sent_label else (mail_links.sender_address(h.sender) or "someone")
                    r.new.append(New(h.uid, h.msgid, who, own_lines(box.text(h.uid))))
            except (OSError, imaplib.IMAP4.error, EOFError) as e:
                if isinstance(e, (imaplib.IMAP4.abort, EOFError)):
                    raise                                # the line dropped: the whole pass failed
                r.ok, r.anchor, r.new = False, None, []
        return p
    except (OSError, imaplib.IMAP4.error, EOFError) as e:
        p.error, p.reads = failure(e), []
        return p
    except Exception as e:
        p.error, p.why, p.reads = "unexpected", type(e).__name__, []
        return p
    finally:
        box.close()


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
        self._failed_kind = ""
        self._retry_at: dict[tuple, datetime] = {}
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
        """Each link whose event is on his calendar, as written from it (the same event id), and ahead."""
        rows = (db or self.ledger.db).execute(
            "SELECT l.*, d.what, d.day, d.kind, d.at FROM mail_links l JOIN mail_dates d ON d.key=l.event_key"
            f" WHERE l.state IN ({','.join('?' * len(states))}) AND d.state='live' AND d.event_id=l.event_id"
            " ORDER BY d.day, l.created_at", states).fetchall()
        return [r for r in rows if self._ahead(r)]

    @staticmethod
    def named(row) -> str:
        day = date.fromisoformat(row["day"])
        at = row["at"] if row["at"] and _HHMM.fullmatch(row["at"]) else ""
        return f"{note_title(Found(row['what'], day, row['kind']))}, {day:%a %b} {day.day}{_clock(at)}"

    # -- each tick ------------------------------------------------------------------------
    def run(self, *, paused: bool) -> None:
        try:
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
        with self.ledger.tx() as db:
            self.ledger.set_meta("mail_heads_read_at", iso(self.ledger.now()), db)
        links = []
        for r in self._links():
            shown = frozenset(x["msgid"] for x in self.ledger.db.execute(
                "SELECT msgid FROM mail_heads WHERE event_key=? AND msgid<>''", (r["event_key"],)))
            links.append(Link(r["event_key"], r["source_msgid"], r["thread"], r["validity"],
                              int(r["last_uid"] or 0), shown))
        owner = (self.address() or "").strip().casefold()
        self._future = self.executor.submit(read_links, self.mailbox(self.address(), self.password()),
                                            links, owner)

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
                for r in self._links(db):
                    db.execute("UPDATE mail_links SET failing_since=? WHERE event_key=? AND failing_since=''",
                               (now, r["event_key"]))
                self.ledger.event("mail_heads_failed", {"error": p.error}, db=db)
            return
        self._failed_kind = ""
        cards = 0
        for r in p.reads:
            with self.ledger.tx() as db:
                if not r.ok:
                    db.execute("UPDATE mail_links SET failing_since=? WHERE event_key=? AND failing_since=''",
                               (now, r.key))
                    continue
                db.execute("UPDATE mail_links SET failing_since='', noted=0 WHERE event_key=?", (r.key,))
                if r.never:
                    db.execute("UPDATE mail_links SET state='none' WHERE event_key=?", (r.key,))
                    log.info("mail heads: a written date's mail can't be linked (%s)", r.never)
                    continue
                if r.anchor is not None:
                    thread, src = r.anchor
                    db.execute("UPDATE mail_links SET state='live', thread=?, validity=?, source_uid=?,"
                               " last_uid=?, read_uid=? WHERE event_key=?",
                               (thread, p.validity, src, src, src, r.key))
                row = db.execute("SELECT l.*, d.what, d.day, d.kind, d.at, d.state AS dstate FROM mail_links l"
                                 " JOIN mail_dates d ON d.key=l.event_key WHERE l.event_key=?", (r.key,)).fetchone()
                if row is None or row["validity"] != p.validity:
                    continue
                for n in r.new:
                    if row["dstate"] != "live" or not self._ahead(row):
                        break
                    had = db.execute("SELECT 1 FROM mail_heads WHERE event_key=? AND (uid=? AND validity=?"
                                     " OR (msgid<>'' AND msgid=?))", (r.key, n.uid, p.validity, n.msgid)).fetchone()
                    if had is not None or self.chat_id is None:
                        continue
                    oid = self._card(db, row, p.validity, n)
                    db.execute("INSERT INTO mail_heads(event_key, validity, uid, msgid, outbox_id, created_at)"
                               " VALUES(?,?,?,?,?,?)", (r.key, p.validity, n.uid, n.msgid, oid, now))
                    cards += 1
                db.execute("UPDATE mail_links SET read_uid=MAX(read_uid, ?) WHERE event_key=?", (r.read_to, r.key))
                self._mark(db, r.key)
        with self.ledger.tx() as db:
            self.ledger.event("mail_heads_read", {"links": len(p.reads), "cards": cards}, db=db)

    def _card(self, db, row, validity: str, n: New) -> int:
        """One heads-up card, queued on the outbox: what it's about, who wrote, and the message's own words."""
        said = render.clip(render.escape(render.inert("\n".join(n.lines))), LINE_CHARS) if n.lines else ""
        text = (f"<b>New mail about {render.escape(self.named(row))}</b>\n"
                f"From: {render.escape(render.inert(n.who))}\n"
                + (f"<i>{said}</i>\n" if said else "<i>(no words of its own)</i>\n")
                + "Nothing on your calendar changed. Take it off asks for your Approve first. "
                  "To move it, tell me in words.")
        target = f"{row['event_key']}|{validity}|{n.uid}"
        off = choices.mint(self.ledger, kind="mail_heads_take_off", target=target, chat_id=self.chat_id,
                           ttl_s=ASK_TTL_S, db=db)
        leave = choices.mint(self.ledger, kind="mail_heads_leave", target=target, chat_id=self.chat_id,
                             ttl_s=ASK_TTL_S, db=db)
        return self.ledger.enqueue(chat_id=self.chat_id, kind="reply", text=render.fit(text),
                                   buttons=[[("Take it off", choices.callback_data(off)),
                                             ("Leave it", choices.callback_data(leave))]],
                                   binds=[{"type": "choice", "nonce": off}, {"type": "choice", "nonce": leave}],
                                   db=db)

    @staticmethod
    def _mark(db, key: str) -> None:
        """The link's marker: what's read, but never past a message whose card isn't posted yet."""
        r = db.execute("SELECT read_uid, validity FROM mail_links WHERE event_key=?", (key,)).fetchone()
        if r is None:
            return
        q = db.execute("SELECT MIN(uid) FROM mail_heads WHERE event_key=? AND validity=? AND state='queued'",
                       (key, r["validity"])).fetchone()[0]
        mark = int(r["read_uid"] or 0) if q is None else min(int(r["read_uid"] or 0), int(q) - 1)
        db.execute("UPDATE mail_links SET last_uid=? WHERE event_key=?", (mark, key))

    def _settle(self) -> None:
        """Each card the outbox posted is seen; one it gave up on is made again next pass. And a removal he
        approved, once done, ends its link."""
        for h in self.ledger.db.execute("SELECT h.*, o.state AS ostate FROM mail_heads h LEFT JOIN outbox o"
                                        " ON o.id=h.outbox_id WHERE h.state='queued'").fetchall():
            if h["ostate"] not in ("sent", "dead", "dropped", None):
                continue                           # still on its way (queued, or held while stopped)
            with self.ledger.tx() as db:
                if h["ostate"] == "sent":
                    db.execute("UPDATE mail_heads SET state='posted' WHERE event_key=? AND validity=? AND uid=?",
                               (h["event_key"], h["validity"], h["uid"]))
                else:                              # it can't be posted: read and offered again next pass
                    db.execute("DELETE FROM mail_heads WHERE event_key=? AND validity=? AND uid=?",
                               (h["event_key"], h["validity"], h["uid"]))
                    db.execute("UPDATE mail_links SET read_uid=MIN(read_uid, ?) WHERE event_key=? AND validity=?",
                               (int(h["uid"]) - 1, h["event_key"], h["validity"]))
                    self.ledger.event("mail_head_again", {"outbox": h["outbox_id"]}, db=db)
                self._mark(db, h["event_key"])
        for h in self.ledger.db.execute("SELECT * FROM mail_heads WHERE answer='asked' AND job_id<>''").fetchall():
            job = self.ledger.job(h["job_id"])
            if job is not None and job["state"] == "executed":
                with self.ledger.tx() as db:
                    db.execute("UPDATE mail_links SET state='off' WHERE event_key=?", (h["event_key"],))
                    db.execute("UPDATE mail_heads SET answer='taken_off' WHERE event_key=? AND answer='asked'",
                               (h["event_key"],))

    # -- his taps ---------------------------------------------------------------------------
    def on_choice(self, kind: str, target: str) -> str:
        key, validity, uid = (target.split("|") + ["", "", ""])[:3]
        row = self.ledger.db.execute(
            "SELECT h.answer, d.what, d.day, d.kind, d.at FROM mail_heads h JOIN mail_dates d ON d.key=h.event_key"
            " WHERE h.event_key=? AND h.validity=? AND h.uid=?", (key, validity, uid if uid.isdigit() else -1)
        ).fetchone()
        if row is None:
            return "Nothing changed."
        named = render.escape(self.named(row))
        if kind == "mail_heads_leave":
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_heads SET answer='left' WHERE event_key=? AND validity=? AND uid=?"
                           " AND answer=''", (key, validity, int(uid)))
            return f"Left as it is: {named}."
        if kind != "mail_heads_take_off":
            return "Nothing changed."
        with self.ledger.tx() as db:
            db.execute("UPDATE mail_heads SET answer='take_off' WHERE event_key=? AND validity=? AND uid=?"
                       " AND answer=''", (key, validity, int(uid)))
        return f"I'll show you the card to take off {named}. Nothing changes until you Approve it."

    def _take_offs(self) -> None:
        if self.remove is None or self.chat_id is None:
            return
        for h in self.ledger.db.execute(
                "SELECT h.*, l.event_id, d.what, d.day, d.kind, d.at, d.state AS dstate FROM mail_heads h"
                " JOIN mail_links l ON l.event_key=h.event_key JOIN mail_dates d ON d.key=h.event_key"
                " WHERE h.answer='take_off'").fetchall():
            ident = (h["event_key"], h["validity"], h["uid"])
            if self.ledger.now() < self._retry_at.get(ident, datetime.min.replace(tzinfo=timezone.utc)):
                continue
            named = self.named(h)
            if h["dstate"] != "live" or not self._ahead(h):
                job, why = "", f"{named} isn't ahead on your calendar any more"
            else:
                day = date.fromisoformat(h["day"])
                job, why = self.remove({"event_id": h["event_id"], "day": h["day"], "named": named,
                                        "title": note_title(Found(h["what"], day, h["kind"]))})
            if job is None:                        # couldn't be made now: again next pass
                self._retry_at[ident] = self.ledger.now() + READ_EVERY
                continue
            self._retry_at.pop(ident, None)
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_heads SET answer=?, job_id=? WHERE event_key=? AND validity=? AND uid=?",
                           ("asked" if job else "cant", job or "", *ident))
                if not job:
                    self.ledger.enqueue(chat_id=self.chat_id, kind="reply", db=db,
                                        text=render.fit(f"Nothing changed: {render.escape(why)}."))

    # -- a thread that can't be read ------------------------------------------------------------
    def _note_unread(self) -> None:
        if self.chat_id is None:
            return
        cutoff = self.ledger.now() - NOTE_AFTER
        due = [r for r in self._links() if r["failing_since"] and not r["noted"]
               and datetime.fromisoformat(r["failing_since"]) <= cutoff]
        if not due:
            return
        lines = "\n".join(render.escape(self.named(r)) for r in due)
        text = ("<b>I couldn't read the mail thread behind this for a day:</b>\n" if len(due) == 1 else
                "<b>I couldn't read the mail threads behind these for a day:</b>\n") + lines + \
               "\nSo new mail there isn't being shown to you yet. Nothing on your calendar changed."
        with self.ledger.tx() as db:
            for r in due:
                db.execute("UPDATE mail_links SET noted=1 WHERE event_key=?", (r["event_key"],))
            self.ledger.enqueue(chat_id=self.chat_id, kind="reply", text=render.fit(text), db=db)
            self.ledger.event("mail_heads_unread", {"links": len(due)}, db=db)

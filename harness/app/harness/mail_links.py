"""Where an event from his mail came from, kept beside it in the ledger (0.25.0).

When a date found in his mail is written onto his calendar (mail_dates.py), the event keeps a link to
the Gmail thread of the very mail it was found in: that mail's Message-ID and thread, as they were when
it was written. Never another mail that only looks like it, and never his own mail, unless it's his
forward of the source to himself. The link lives in the ledger's mail_links table, never in the event's
own text. mail_sources.py reads only new mail, and only a new message on that exact thread re-checks the
event. Events written before this version have no link.

Everything here is plain code on the Pi: no model sees anything in this file.
"""
from __future__ import annotations

import re
from datetime import date, datetime
from email.utils import parseaddr

from .ledger import iso

_FORWARD = re.compile(r"(?i)^\s*(fwd?|fw)\s*:")


def sender_address(header: str) -> str:
    return parseaddr(header or "")[1].strip().casefold()


def forwarded(subject: str) -> bool:
    """A forward ("Fwd: ...", "Fw: ..."), by its subject."""
    return bool(_FORWARD.match(subject or ""))


def thread_hex(value: str | int) -> str:
    """Gmail's thread id as its API gives it (hex), from IMAP's X-GM-THRID (decimal)."""
    try:
        return format(int(value), "x")
    except (TypeError, ValueError):
        return ""


def thread_dec(hexid: str) -> str:
    try:
        return str(int(hexid, 16))
    except (TypeError, ValueError):
        return ""


# -- the ledger --------------------------------------------------------------------------------

def found(db, now: datetime, *, key: str, thread: str, sender: str, message_id: str) -> None:
    """A candidate link: the entry `key` was found in this mail, on this thread. It goes live only when
    that entry is written (written()). Kept once an entry: a later mail never replaces it."""
    if not key or not thread:
        return
    db.execute("INSERT OR IGNORE INTO mail_links(event_key, thread, sender, source_msgid, last_msgid, state,"
               " created_at) VALUES(?,?,?,?,?,'found',?)", (key, thread, sender, message_id, message_id, iso(now)))


def written(db, key: str, message_id: str) -> None:
    """The entry `key` is on his calendar now, written from the mail `message_id`: its link goes live, and
    only when that link came from that very mail."""
    db.execute("UPDATE mail_links SET state='live' WHERE event_key=? AND state='found' AND source_msgid=?",
               (key, message_id))


def live_thread(db, key: str) -> str:
    """The thread of the entry `key`'s live link, or "" when it has none."""
    r = db.execute("SELECT thread FROM mail_links WHERE event_key=? AND state='live' LIMIT 1", (key,)).fetchone()
    return r["thread"] if r is not None else ""


def thread_of(db, message_id: str) -> str:
    """The thread of the mail `message_id`, as kept when a date was found in it, or "" when not known."""
    if not message_id:
        return ""
    r = db.execute("SELECT thread FROM mail_links WHERE source_msgid=? LIMIT 1", (message_id,)).fetchone()
    return r["thread"] if r is not None else ""


def live(db, today: date) -> list:
    """Each live link whose event is on his calendar from today on, with the event as held (mail_dates)."""
    return db.execute(
        "SELECT l.*, d.what, d.day, d.kind, d.at FROM mail_links l"
        " JOIN mail_dates d ON d.key=l.event_key WHERE l.state='live' AND d.state='live' AND d.day>=?"
        " ORDER BY d.day, l.created_at", (today.isoformat(),)).fetchall()

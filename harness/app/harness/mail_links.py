"""Where an event from his mail came from, kept beside it in the ledger (0.25.0).

When the mail-date path writes a date onto his Gmail calendar (mail_dates._write_found), the event
keeps a link to the very mail it was found in: that mail's Message-ID and the calendar event's id.
mail_heads.py then finds that exact mail in All Mail (by its Message-ID, never by what it says) and
keeps Gmail's own id for that message (X-GM-MSGID), its thread, From and Date, and its All Mail UID
within UIDVALIDITY. Never another mail that only looks like it, and never his own mail, unless it is
his forward of the source. The link lives only in the ledger's mail_links table, never in the event's
own text. Events written before this version have none. A link follows its event: a later write of the
same entry gives it that write's event id, and keeps its thread and marker.

Round 2: the write can also keep the Date the mail-date read saw on that mail (`sent`, an aware datetime).
When it is kept, the first find in All Mail must carry that same Date (same_date), so a replacement sent
later under the same Message-ID and From is never taken for it.

Plain code: no model sees anything here.
"""
from __future__ import annotations

import re
from datetime import datetime
from email.utils import parseaddr, parsedate_to_datetime

from .ledger import iso

# A well-formed Message-ID, safe to search for: <left@right>, both sides there, one @, and no quote,
# backslash, space or angle bracket inside (so "<abc>", "<@x>" and "<a@>" make no link).
_MSGID = re.compile(r"<[!#-;=?A-\[\]-~]{1,200}@[!#-;=?A-\[\]-~]{1,200}>")
_FORWARD = re.compile(r"(?i)^\s*(fwd?|fw)\s*:")


def written(db, now: datetime, *, key: str, message_id: str, event_id: str,
            sent: datetime | None = None) -> None:
    """The entry `key`, found in the mail `message_id`, is on his calendar now as `event_id`. Only a real
    Message-ID makes a link (a mail with none was kept as "uid:N", which names no exact mail). A later
    write of the same entry gives the link that write's event id, and keeps its thread and marker. `sent`:
    the Date the mail-date read saw on that mail, kept for the first find (round 2)."""
    if not key or not event_id or not _MSGID.fullmatch(message_id or ""):
        return
    read_date = iso(sent) if isinstance(sent, datetime) and sent.tzinfo is not None else ""
    db.execute("INSERT INTO mail_links(event_key, event_id, source_msgid, read_date, created_at, read_at)"
               " VALUES(?,?,?,?,?,?) ON CONFLICT(event_key) DO UPDATE SET event_id=excluded.event_id",
               (key, event_id, message_id, read_date, iso(now), iso(now)))


def sender_address(header: str) -> str:
    """An address, from a From header or a bare address alike ("Clinic <A@x>" and "a@x" give "a@x")."""
    return parseaddr(header or "")[1].strip().casefold()


def same_sender(a: str, b: str) -> bool:
    """Two senders are one when both give the same address (round 2: compared the same way on both sides)."""
    x = sender_address(a)
    return bool(x) and x == sender_address(b)


def same_date(header: str, read_date: str) -> bool:
    """A Date header names the instant the mail-date read kept (read_date, ISO). An unreadable one doesn't."""
    try:
        got = parsedate_to_datetime(header or "")
        want = datetime.fromisoformat(read_date)
    except (TypeError, ValueError, IndexError):
        return False
    if got is None or got.tzinfo is None or want.tzinfo is None:
        return False
    return got == want


def forwarded(subject: str) -> bool:
    """A forward ("Fwd: ...", "Fw: ..."), by its subject."""
    return bool(_FORWARD.match(subject or ""))


def safe_msgid(message_id: str) -> bool:
    return bool(_MSGID.fullmatch(message_id or ""))

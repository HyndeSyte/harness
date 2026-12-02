"""Where an event from his mail came from, kept beside it in the ledger (0.25.0).

When the mail-date path writes a date onto his Gmail calendar (mail_dates._write_found), the event
keeps a link to the very mail it was found in: that mail's Message-ID and the calendar event's id.
mail_heads.py then finds that exact mail in All Mail (by its Message-ID, never by what it says) and
keeps its Gmail thread id and its All Mail UID within UIDVALIDITY. Never another mail that only looks
like it, and never his own mail, unless it is his forward of the source. The link lives only in the
ledger's mail_links table, never in the event's own text. Events written before this version have none.

Plain code: no model sees anything here.
"""
from __future__ import annotations

import re
from datetime import datetime
from email.utils import parseaddr

from .ledger import iso

_MSGID = re.compile(r"<[!#-\[\]-~]{1,250}>")   # as mail_dates._MSGID: a Message-ID safe to search for
_FORWARD = re.compile(r"(?i)^\s*(fwd?|fw)\s*:")


def written(db, now: datetime, *, key: str, message_id: str, event_id: str) -> None:
    """The entry `key`, found in the mail `message_id`, is on his calendar now as `event_id`. Only a real
    Message-ID makes a link (a mail with none was kept as "uid:N", which names no exact mail). Kept once:
    a later write never replaces it."""
    if not key or not event_id or not _MSGID.fullmatch(message_id or ""):
        return
    db.execute("INSERT OR IGNORE INTO mail_links(event_key, event_id, source_msgid, created_at)"
               " VALUES(?,?,?,?)", (key, event_id, message_id, iso(now)))


def sender_address(header: str) -> str:
    return parseaddr(header or "")[1].strip().casefold()


def forwarded(subject: str) -> bool:
    """A forward ("Fwd: ...", "Fw: ..."), by its subject."""
    return bool(_FORWARD.match(subject or ""))


def safe_msgid(message_id: str) -> bool:
    return bool(_MSGID.fullmatch(message_id or ""))

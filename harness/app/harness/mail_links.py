"""Where an event from his mail came from, kept beside it in the ledger (0.25.0).

When a date from his mail goes on his calendar (mail_dates.py), or another email turns out to be
about one already there, the event keeps a link to its source: the Gmail thread it came in on, who
sent it, a booking system's reference when the email carries one, and a calendar invite's UID when it
came with one. The link lives in the ledger's mail_links table, never in the event's own text.
mail_sources.py reads only new mail, and only mail on those threads or from those senders re-checks
an event.

Everything here is plain code on the Pi: no model sees anything in this file.
"""
from __future__ import annotations

import email
import email.policy
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from email.utils import parseaddr
from zoneinfo import ZoneInfo

from . import ical
from .ledger import iso

# Booking systems and reminder services: mail from them is structured, so a cancellation or a new
# time is read from the mail itself, and the model only reads mail from people who just write.
BOOKING_DOMAINS = (
    "zocdoc.com", "calendly.com", "acuityscheduling.com", "squareup.com", "square.site", "setmore.com",
    "simplybook.me", "mindbodyonline.com", "vagaro.com", "booksy.com", "fresha.com", "schedulicity.com",
    "appointy.com", "opentable.com", "resy.com", "doctolib.com", "nexhealth.com", "solutionreach.com",
    "lighthouse360.com", "weave.com", "demandforce.com", "yourdentalvisit.com", "mychart.org",
    "mychart.com", "athenahealth.com", "phreesia.com", "patientpop.com", "healthgrades.com",
    "localmed.com", "flexbooker.com", "10to8.com", "youcanbook.me", "timetap.com", "booker.com",
)
_REF = re.compile(
    r"(?i)\b(?:booking|confirmation|reservation|appointment|reference|ref)\b\s*"
    r"(?:no\.?|number|num|#|id|code)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,23})\b")
LINKED_STATES = ("live",)


def sender_address(header: str) -> str:
    return parseaddr(header or "")[1].strip().casefold()


def domain_of(address: str) -> str:
    return address.rsplit("@", 1)[1] if "@" in address else ""


def booking_sender(address: str) -> bool:
    """A booking system or reminder service, by its domain (a subdomain counts)."""
    d = domain_of(address)
    return any(d == b or d.endswith("." + b) for b in BOOKING_DOMAINS)


def booking_ref(text: str) -> str:
    """A booking reference the mail carries ("Confirmation #AB12CD", "Booking ref: 448812"), upper-cased,
    or "". It must hold a digit, so "Appointment reminder" names none."""
    for m in _REF.finditer(text or ""):
        ref = m.group(1).upper().strip("-")
        if any(ch.isdigit() for ch in ref) and len(ref) >= 4:
            return ref
    return ""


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


@dataclass(frozen=True)
class Invite:
    """A calendar invite in a mail: METHOD (REQUEST, CANCEL), its UID and SEQUENCE, and when."""
    method: str
    uid: str
    sequence: int
    start: datetime | date | None
    end: datetime | date | None


def invite_of(raw: bytes, tz: str = "UTC") -> Invite | None:
    """The first text/calendar part of a mail (or an .ics attachment), or None. A part that can't be
    read is no invite: the mail is then read like any other."""
    try:
        msg = email.message_from_bytes(raw or b"", policy=email.policy.default)
    except Exception:
        return None
    for part in msg.walk():
        name = (part.get_filename() or "").casefold()
        if part.get_content_type() != "text/calendar" and not name.endswith(".ics"):
            continue
        try:
            body = part.get_content()
        except (LookupError, ValueError, AttributeError):
            continue
        if isinstance(body, bytes):
            body = body.decode("utf-8", "replace")
        got = parse_invite(str(body), tz)
        if got is not None:
            return got
    return None


def parse_invite(text: str, tz: str = "UTC") -> Invite | None:
    try:
        cal, events = ical.parse_calendar(text)
    except Exception:
        return None
    if not events:
        return None
    ev = events[0]
    method = str(cal.get("METHOD", "")).strip().upper()
    if (ev.first("STATUS") and ev.first("STATUS").value.strip().upper() == "CANCELLED") and not method:
        method = "CANCEL"
    zone = ZoneInfo(tz)
    try:
        start = ical.parse_when(ev.first("DTSTART"), zone) if ev.first("DTSTART") else None
        if ev.first("DTEND"):
            end = ical.parse_when(ev.first("DTEND"), zone)
        elif ev.first("DURATION") and start is not None:
            end = start + ical.parse_duration(ev.first("DURATION").value)
        else:
            end = None
    except (ical.Unreadable, ValueError, TypeError):
        return None
    try:
        seq = int((ev.first("SEQUENCE").value if ev.first("SEQUENCE") else "0").strip())
    except ValueError:
        seq = 0
    if not ev.uid or method not in ("REQUEST", "CANCEL", "PUBLISH"):
        return None
    return Invite(method, ev.uid.strip(), seq, start, end)


# -- the ledger --------------------------------------------------------------------------------

def link(db, now: datetime, *, key: str, thread: str, sender: str, booking: str = "", ics_uid: str = "",
         sent: datetime | None = None, message_id: str = "") -> None:
    """The event `key` (a mail_dates row) came from, or is about, this thread. Kept once a thread; a
    second mail on it only fills in what the first didn't carry."""
    if not key or not thread:
        return
    db.execute("INSERT OR IGNORE INTO mail_links(event_key, thread, sender, booking, ics_uid, last_at, last_msgid,"
               " created_at) VALUES(?,?,?,?,?,?,?,?)",
               (key, thread, sender, booking, ics_uid, iso(sent) if sent else "", message_id, iso(now)))
    db.execute("UPDATE mail_links SET booking=? WHERE event_key=? AND thread=? AND booking=''", (booking, key, thread))
    db.execute("UPDATE mail_links SET ics_uid=? WHERE event_key=? AND thread=? AND ics_uid=''", (ics_uid, key, thread))
    if sent is not None:
        db.execute("UPDATE mail_links SET last_at=?, last_msgid=? WHERE event_key=? AND thread=? AND last_at<?",
                   (iso(sent), message_id, key, thread, iso(sent)))


def live(db, today: date) -> list:
    """Each link whose event is on his calendar from today on, with the event as held (mail_dates)."""
    return db.execute(
        "SELECT l.*, d.what, d.day, d.kind, d.at, d.event_id, d.state AS held FROM mail_links l"
        " JOIN mail_dates d ON d.key=l.event_key WHERE l.state='live' AND d.state='live' AND d.day>=?"
        " ORDER BY d.day, l.created_at", (today.isoformat(),)).fetchall()


def linked_threads(db, today: date) -> frozenset[str]:
    return frozenset(r["thread"] for r in live(db, today))


def linked_key(db, *, thread: str = "", ics_uid: str = "") -> str:
    """The live event a thread or an invite UID is linked to, or ""."""
    if thread:
        r = db.execute("SELECT l.event_key FROM mail_links l JOIN mail_dates d ON d.key=l.event_key"
                       " WHERE l.thread=? AND l.state='live' AND d.state='live' LIMIT 1", (thread,)).fetchone()
        if r is not None:
            return r["event_key"]
    if ics_uid:
        r = db.execute("SELECT l.event_key FROM mail_links l JOIN mail_dates d ON d.key=l.event_key"
                       " WHERE l.ics_uid=? AND l.state='live' AND d.state='live' LIMIT 1", (ics_uid,)).fetchone()
        if r is not None:
            return r["event_key"]
    return ""


def since(value: str) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if value else None
    except ValueError:
        return None


def newer(sent: datetime | None, than: str) -> bool:
    """Whether a message sent at `sent` is newer than the link's last one. A message with no date of its
    own counts as new; one within a second of the last is the same."""
    last = since(than)
    if last is None or sent is None:
        return True
    return sent - last > timedelta(seconds=1)

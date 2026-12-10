"""Invitation updates in his mail (iMIP, RFC 6047): the one kind of mail that changes his calendar by itself.

Harness 0.29.0. Anything else in his mail that would change his plan (an email saying an appointment moved, a date for
the Family calendar) comes to him as one card with Apply and Leave it (mail_dates.py). An invitation update is
different: it is structured, it names the event it updates by its UID, and it comes from the one person who may change
that event, its organizer. So it is applied with no card, but only when every one of these holds:

- the email carries a text/calendar part whose METHOD is REQUEST (an update) or CANCEL;
- its event has a UID, no RECURRENCE-ID and no repeat rule (one whole, one-off event);
- an event with that UID is already on his Gmail calendar, not repeating;
- the email's From address is exactly the ORGANIZER the update names, and exactly the organizer of the event already on
  his calendar (the addresses compared whole, ignoring case; never by domain);
- its SEQUENCE is higher than the event's own;
- the email's Message-ID was never applied before (replay-protected in the ledger).

An update moves the event to the new start and end and takes its new title and place; a cancel takes it off his
calendar. Nothing is sent to anyone (sendUpdates=none). What was done goes to him as a plain line, with no button.
"""
from __future__ import annotations

import email
import email.policy
import hashlib
import logging
from dataclasses import dataclass
from datetime import date, datetime
from email.utils import getaddresses
from zoneinfo import ZoneInfo

from . import ical

log = logging.getLogger(__name__)

METHODS = ("REQUEST", "CANCEL")
MAX_PARTS = 4
MAX_ICS = 100_000
SEEN = "imip_seen:"                    # + a hash of the email's Message-ID: applied (or turned down) once


@dataclass
class Invite:
    method: str
    uid: str
    sequence: int
    organizer: str                     # the address in its ORGANIZER, lower case
    start: datetime | date | None
    end: datetime | date | None
    summary: str
    location: str


def _address(value: str) -> str:
    v = (value or "").strip()
    if v.lower().startswith("mailto:"):
        v = v[7:]
    return v.strip().lower()


def sender(raw: bytes) -> tuple[str, str]:
    """(the From address, lower case, or "" when there isn't exactly one; the Message-ID)."""
    msg = email.message_from_bytes(raw, policy=email.policy.compat32)
    froms = getaddresses(msg.get_all("From", []))
    addr = froms[0][1].strip().lower() if len(froms) == 1 and "@" in froms[0][1] else ""
    return addr, str(msg.get("Message-ID", "") or "").strip()


def parts(raw: bytes) -> list[str]:
    """The text/calendar parts of an email, as text (at most MAX_PARTS)."""
    msg = email.message_from_bytes(raw, policy=email.policy.compat32)
    out = []
    for part in msg.walk():
        if part.get_content_type() not in ("text/calendar", "application/ics") or part.is_multipart():
            continue
        try:
            body = part.get_payload(decode=True) or b""
        except Exception:
            continue
        text = body.decode(part.get_content_charset() or "utf-8", errors="replace")[:MAX_ICS]
        out.append(text)
        if len(out) >= MAX_PARTS:
            break
    return out


def invites(raw: bytes, tz: str) -> list[Invite]:
    """Each update or cancel of one whole one-off event the email's calendar parts carry. Anything else (a reply, a
    counter, a day of a series, a repeating event, one with no UID) is left out."""
    out: list[Invite] = []
    local = ZoneInfo(tz)
    for text in parts(raw):
        try:
            cal, events = ical.parse_calendar(text)
        except (ValueError, TypeError, ical.Unreadable):
            continue
        method = str(cal.get("METHOD", "")).strip().upper()
        if method not in METHODS:
            continue
        for ev in events:
            if not ev.uid or ev.first("RECURRENCE-ID") is not None or ev.first("RRULE") is not None:
                continue
            org = ev.first("ORGANIZER")
            try:
                seq = int((ev.first("SEQUENCE").value if ev.first("SEQUENCE") else "0").strip())
                start = ical.parse_when(ev.first("DTSTART"), local) if ev.first("DTSTART") else None
                end = (start + ical._end_of(ev, start, local)) if start is not None else None
            except (ValueError, TypeError, AttributeError, ical.Unreadable):
                continue
            if method == "REQUEST" and start is None:
                continue
            out.append(Invite(method, ev.uid.strip(), seq, _address(org.value if org else ""), start, end,
                              ical.unescape(ev.first("SUMMARY").value) if ev.first("SUMMARY") else "",
                              ical.unescape(ev.first("LOCATION").value) if ev.first("LOCATION") else ""))
    return out


def seen_key(message_id: str, raw: bytes) -> str:
    """The ledger key that keeps an email's update from being applied twice: its Message-ID, or the email itself when
    it has none."""
    basis = message_id.strip().lower().encode() if message_id.strip() else raw
    return SEEN + hashlib.sha256(basis).hexdigest()[:32]


def _side(when) -> dict:
    if isinstance(when, datetime):
        return {"dateTime": when.isoformat()}
    return {"date": when.isoformat()}


def check(inv: Invite, frm: str, event: dict | None) -> str:
    """Why this update can't be applied, or "" when it can (see the module's list)."""
    if not frm or not inv.organizer or frm != inv.organizer:
        return "it isn't from the event's organizer"
    if event is None or event.get("status") == "cancelled":
        return "no event with that id is on his calendar"
    if event.get("recurringEventId") or event.get("recurrence"):
        return "the event on his calendar repeats"
    if str(((event.get("organizer") or {}).get("email") or "")).strip().lower() != frm:
        return "the event on his calendar has another organizer"
    try:
        have = int(event.get("sequence") or 0)
    except (TypeError, ValueError):
        return "the event's own version can't be read"
    if inv.sequence <= have:
        return "it is no newer than the event on his calendar"
    return ""


def apply(google, address: str, inv: Invite, frm: str, tz: str) -> tuple[str, str]:
    """(outcome, a line for him). Outcome: "done", "skipped" (the update doesn't qualify; nothing written) or
    "unknown" (his calendar couldn't be read or didn't answer)."""
    found = google.by_ical_uid(address, inv.uid)
    if found is None:
        return "unknown", ""
    event = found[0] if len(found) == 1 else None
    if len(found) > 1:
        return "skipped", ""
    why = check(inv, frm, event)
    if why:
        log.info("invitation update for one event not applied: %s", why)
        return "skipped", ""
    name = (event.get("summary") or inv.summary or "an event").strip()
    if inv.method == "CANCEL":
        out = google.drop(address, event["id"], event.get("etag"))
        if out.kind not in ("ok", "gone"):
            return "unknown", ""
        return "done", f"Took off “{name}” from your Gmail calendar: its organizer cancelled it."
    fields = {"start": _side(inv.start), "end": _side(inv.end if inv.end is not None else inv.start),
              "sequence": inv.sequence}
    if inv.summary:
        fields["summary"] = inv.summary
    if inv.location:
        fields["location"] = inv.location
    out = google.change(address, event["id"], fields, event.get("etag"))
    if out.kind != "ok":
        return ("unknown" if out.kind == "unknown" else "skipped"), ""
    when = inv.start.astimezone(ZoneInfo(tz)) if isinstance(inv.start, datetime) else inv.start
    said = (f"{when:%a %b} {when.day}" if isinstance(when, date) and not isinstance(when, datetime) else
            f"{when:%a %b} {when.day} at {when.strftime('%I:%M %p').lstrip('0')}") if when is not None else ""
    return "done", (f"Moved “{inv.summary or name}” on your Gmail calendar to {said}: its organizer "
                    "updated the invitation.")


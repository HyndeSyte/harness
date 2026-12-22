"""Invitation updates in his mail (iMIP, RFC 6047): the one kind of mail that changes his calendar by itself.

Harness 0.28.0. Anything else in his mail that would change his plan (an email saying an appointment moved, a date for
the Family calendar) comes to him as one card with Apply and Leave it (mail_dates.py). An invitation update is
different: it is structured, it names the event it updates by its UID, and it comes from the one person who may change
that event, its organizer. So it is applied with no card, but only when every one of these holds:

- the email carries a text/calendar part whose METHOD is REQUEST (an update) or CANCEL;
- its event has a UID, no RECURRENCE-ID and no repeat rule (one whole, one-off event);
- an event with that UID is already on his Gmail calendar, not repeating;
- the email's From address is exactly the ORGANIZER the update names, and exactly the organizer of the event already on
  his calendar (the addresses compared whole, ignoring case; never by domain);
- the email is authentic: Gmail's own verdict (the topmost Authentication-Results header from mx.google.com) shows
  dmarc=pass for the From address's domain, or dkim=pass signed by that domain or a parent of it. Both From and
  ORGANIZER are written by the sender, and Gmail lets a forged From reach the inbox when the domain doesn't enforce
  DMARC, so without this anyone could move his events;
- its SEQUENCE is higher than the event's own;
- the email's Message-ID was never applied before (replay-protected in the ledger).

An update moves the event to the new start and end and takes its new title and place; a cancel takes it off his
calendar. Nothing is sent to anyone (sendUpdates=none). What was done goes to him as a plain line, with no button.
A write whose answer was lost is settled by what his calendar shows at the next look (_settle), never sent again blind.
"""
from __future__ import annotations

import email
import email.policy
import hashlib
import json
import logging
import re
from dataclasses import dataclass
from datetime import date, datetime
from email.utils import getaddresses
from typing import Callable
from zoneinfo import ZoneInfo

from . import ical

log = logging.getLogger(__name__)

METHODS = ("REQUEST", "CANCEL")
MAX_PARTS = 4
MAX_ICS = 100_000
AUTHSERV = "mx.google.com"         # whose Authentication-Results are believed: Gmail's own, the topmost
SEEN = "imip_seen:"                    # + a hash of the email's Message-ID: applied (or turned down) once
TAG = "imip"                           # the private property an applied update leaves on the event (_tag)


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


def _uncomment(text: str) -> str:
    """An Authentication-Results value with its (comments) taken out, nested ones too; quoted strings kept."""
    out, depth, quoted, escaped = [], 0, False, False
    for ch in text:
        if escaped:
            escaped = False
            if depth == 0:
                out.append(ch)
            continue
        if ch == "\\":
            escaped = True
            if depth == 0:
                out.append(ch)
            continue
        if quoted:
            quoted = ch != '"'
            out.append(ch)
        elif ch == '"' and depth == 0:
            quoted = True
            out.append(ch)
        elif ch == "(":
            depth += 1
        elif ch == ")" and depth:
            depth -= 1
        elif depth == 0:
            out.append(ch)
    return "".join(out)


def _split(text: str) -> list[str]:
    """Split at each ; outside a quoted string, so a quoted value (an envelope sender, say) can't add a result."""
    out, cur, quoted, escaped = [], [], False, False
    for ch in text:
        if escaped:
            escaped = False
        elif ch == "\\" and quoted:
            escaped = True
        elif ch == '"':
            quoted = not quoted
        elif ch == ";" and not quoted:
            out.append("".join(cur))
            cur = []
            continue
        cur.append(ch)
    out.append("".join(cur))
    return out


_TOKEN = re.compile(r'([A-Za-z0-9_.\-]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^\s;"]*)')


def _results(value: str) -> tuple[str, list[tuple[str, str, dict[str, str]]]]:
    """(the authserv-id, lower case; each result as (method, result, {property: value})), from one
    Authentication-Results header (RFC 8601)."""
    pieces = _split(_uncomment(" ".join(str(value).split())))
    head = pieces[0].split()
    authserv = head[0].strip().lower() if head else ""
    out = []
    for piece in pieces[1:]:
        found = [(k.lower(), v.strip('"').strip()) for k, v in _TOKEN.findall(piece)]
        if not found:
            continue
        (method, result), props = found[0], {k: v.lower() for k, v in found[1:]}
        out.append((method, result.lower(), props))
    return authserv, out


def _authentic(msg, addr: str) -> bool:
    """Whether Gmail vouches for the From address's domain: the topmost Authentication-Results header whose
    authserv-id is mx.google.com shows dmarc=pass with header.from that domain, or dkim=pass with header.d (or, when
    Gmail names no header.d, the domain of header.i, which is always header.d or under it) that domain or a parent of
    it. Any header further down, or from anyone else, could have been written by the sender, so it is never read."""
    domain = addr.rpartition("@")[2].strip().lower().rstrip(".")
    if not addr or not domain:
        return False
    for value in msg.get_all("Authentication-Results", []):
        authserv, results = _results(value)
        if authserv != AUTHSERV:
            continue
        for method, result, props in results:
            if result != "pass":
                continue
            if method == "dmarc" and props.get("header.from", "").rstrip(".") == domain:
                return True
            if method == "dkim":
                signer = props.get("header.d") or props.get("header.i", "").rpartition("@")[2]
                signer = signer.rstrip(".")
                if signer and (domain == signer or domain.endswith("." + signer)):
                    return True
        return False
    return False


def sender(raw: bytes) -> tuple[str, str, bool]:
    """(the From address, lower case, or "" when there isn't exactly one; the Message-ID; whether the email is
    authentic for that address's domain, by Gmail's own Authentication-Results (_authentic))."""
    msg = email.message_from_bytes(raw, policy=email.policy.compat32)
    froms = getaddresses(msg.get_all("From", []))
    addr = froms[0][1].strip().lower() if len(froms) == 1 and "@" in froms[0][1] else ""
    return addr, str(msg.get("Message-ID", "") or "").strip(), _authentic(msg, addr)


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
    """The other kind is cleared: Google keeps what a change doesn't name, and refuses a time and a date together."""
    if isinstance(when, datetime):
        return {"dateTime": when.isoformat(), "date": None}
    return {"date": when.isoformat(), "dateTime": None, "timeZone": None}


def check(inv: Invite, frm: str, event: dict | None, authenticated: bool) -> str:
    """Why this update can't be applied, or "" when it can (see the module's list). authenticated is sender()'s third
    value."""
    if not frm or not inv.organizer or frm != inv.organizer:
        return "it isn't from the event's organizer"
    if not authenticated:
        return "Gmail found no passing DMARC or DKIM for the organizer's domain"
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


def _words(value) -> str:
    return " ".join(str(value or "").split())


def _moment(part) -> datetime | date | None:
    try:
        if part.get("dateTime"):
            return datetime.fromisoformat(str(part["dateTime"]).replace("Z", "+00:00"))
        return date.fromisoformat(part["date"])
    except (AttributeError, KeyError, TypeError, ValueError):
        return None


SHOWN = ("start", "end", "summary", "location")


def _guests(event: dict) -> str:
    return hashlib.sha256(json.dumps(event.get("attendees") or [], sort_keys=True).encode()).hexdigest()[:16]


def _shows(event: dict, fields: dict) -> bool:
    """Whether the event has every one of these fields: times compared as moments, words however they're spaced."""
    return all(_moment(event.get(k)) == _moment(v) is not None if k in ("start", "end")
               else _words(event.get(k)) == _words(v) for k, v in fields.items() if k in SHOWN)


def _fields(inv: Invite) -> dict:
    """What an update writes on the event."""
    return {"start": _side(inv.start), "end": _side(inv.end if inv.end is not None else inv.start),
            "sequence": inv.sequence, **({"summary": inv.summary} if inv.summary else {}),
            **({"location": inv.location} if inv.location else {})}


def _private(event: dict) -> dict:
    return (event.get("extendedProperties") or {}).get("private") or {}


def _tag(inv: Invite) -> str:
    """Our own mark for this update, written on the event with it (TAG): it stays through his edits, so an event that
    has it took the update, whatever it shows now."""
    return hashlib.sha256(repr((inv.uid, _fields(inv))).encode()).hexdigest()[:16]


def _done(inv: Invite, name: str, tz: str) -> tuple[str, str]:
    if inv.method == "CANCEL":
        return "done", f"Took off “{name}” from your Gmail calendar: its organizer cancelled it."
    when = inv.start.astimezone(ZoneInfo(tz)) if isinstance(inv.start, datetime) else inv.start
    said = f"{when:%a %b} {when.day}" + (f" at {when.strftime('%I:%M %p').lstrip('0')}"
                                         if isinstance(when, datetime) else "")
    return "done", (f"Moved “{inv.summary or name}” on your Gmail calendar to {said}: its organizer "
                    "updated the invitation.")


def _settle(inv: Invite, event: dict | None, was: dict, tz: str) -> tuple[str, str] | None:
    """What became of an earlier try, by what his calendar shows now; None when it goes again. `was` is the event just
    before that try, with "no" when Google clearly turned it down.

    It goes again only when that can't undo anything he did: the event is the very version it was; or it shows the
    same details and either the try was turned down, or it is a move that left neither of its signs (our mark, its
    update number) and only a guest's reply is new. Anything else may be his own doing, the old details put back or a
    cancelled event restored included: left as it is, and said."""
    name, cancel, no = _words(was.get("summary")) or inv.summary or "an event", inv.method == "CANCEL", was.get("no")
    if event is None:                          # a move of an event gone since: nothing of ours to correct
        return _done(inv, name, tz) if cancel and not no else ("skipped", "")
    if was.get("etag") and event.get("etag") == was["etag"]:
        return None
    try:
        number = int(event.get("sequence") or 0)
    except (TypeError, ValueError):
        number = 0
    ours = not cancel and _private(event).get(TAG) == _tag(inv)
    if not cancel and _shows(event, _fields(inv)):
        return _done(inv, name, tz) if ours or not no else ("skipped", "")
    if number > inv.sequence:
        return "skipped", ""                   # a newer update is on it
    landed = ours or (not cancel and number == inv.sequence)
    if not landed and _shows(event, was) and (no or (not cancel and _guests(event) != was.get("guests"))):
        return None
    if cancel:
        return "left", (f"The organizer cancelled “{name}”, but the event was changed while I waited for Google, so I "
                        "left it on your Gmail calendar.")
    how = "reached" if landed else "wasn't applied to" if no else "may have reached"
    return "left", (f"An update to “{name}” from its organizer {how} your Gmail calendar. The event was changed since, "
                    "so I left it as it is.")


def apply(google, address: str, inv: Invite, frm: str, tz: str, authenticated: bool, *, sent: dict | None = None,
          mark: Callable[[dict], None] = lambda was: None) -> tuple[str, str]:
    """(outcome, a line for him). Outcome: "done", "skipped" (the update doesn't qualify; nothing written), "left"
    (_settle: changed since, so left alone), "unknown" (his calendar couldn't be read or gave no clear answer) or
    "refused" (a clear no: nothing written, it can be tried again). authenticated is sender()'s third value: an email
    Gmail doesn't vouch for is turned down before his calendar is even read. mark saves the event as it is just
    before the write, which doesn't go if that raises; sent is what it saved for an earlier try at this update."""
    if not authenticated:
        log.info("invitation update for one event not applied: %s", check(inv, frm, None, authenticated))
        return "skipped", ""
    found = google.by_ical_uid(address, inv.uid)
    if found is None:
        return "unknown", ""
    found = [e for e in found if e.get("status") != "cancelled"]
    if len(found) > 1:
        return "skipped", ""
    event = found[0] if found else None
    settled = _settle(inv, event, sent, tz) if sent else None
    if settled is not None:
        return settled
    why = check(inv, frm, event, authenticated)
    if why:
        log.info("invitation update for one event not applied: %s", why)
        return "skipped", ""
    mark({**{k: event.get(k) for k in (*SHOWN, "etag")}, "guests": _guests(event)})
    if inv.method == "CANCEL":
        out = google.drop(address, event["id"], event.get("etag"))
    else:
        out = google.change(address, event["id"], {**_fields(inv), "extendedProperties": {
            "private": {**_private(event), TAG: _tag(inv)}}}, event.get("etag"))
    if out.kind == "ok" or (out.kind == "gone" and inv.method == "CANCEL"):
        return _done(inv, (event.get("summary") or inv.summary or "an event").strip(), tz)
    # A 408 comes from google_cal as "failed", but it is no clear no.
    return ("unknown" if out.kind == "unknown" or getattr(out, "status", None) == 408 else "refused"), ""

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
A write with no clear yes goes again only to the very version of the event it was first sent for (apply).
"""
from __future__ import annotations

import email
import email.policy
import hashlib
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


def _sender(inv: Invite, frm: str, authenticated: bool) -> str:
    """Why this email can't speak for the event's organizer, or ""."""
    if not frm or not inv.organizer or frm != inv.organizer:
        return "it isn't from the event's organizer"
    return "" if authenticated else "Gmail found no passing DMARC or DKIM for the organizer's domain"


def _organizer(event: dict) -> str:
    return str(((event.get("organizer") or {}).get("email") or "")).strip().lower()


def check(inv: Invite, frm: str, event: dict | None, authenticated: bool) -> str:
    """Why this update can't be applied, or "" when it can (see the module's list). authenticated is sender()'s third
    value."""
    why = _sender(inv, frm, authenticated)
    if why:
        return why
    if event is None or event.get("status") == "cancelled":
        return "no event with that id is on his calendar"
    if event.get("recurringEventId") or event.get("recurrence"):
        return "the event on his calendar repeats"
    if _organizer(event) != frm:
        return "the event on his calendar has another organizer"
    try:
        have = int(event.get("sequence") or 0)
    except (TypeError, ValueError):
        return "the event's own version can't be read"
    if inv.sequence <= have:
        return "it is no newer than the event on his calendar"
    return ""


def _fields(inv: Invite) -> dict:
    """What an update writes on the event."""
    return {"start": _side(inv.start), "end": _side(inv.end if inv.end is not None else inv.start),
            "sequence": inv.sequence, **({"summary": inv.summary} if inv.summary else {}),
            **({"location": inv.location} if inv.location else {})}


def _day(when: datetime | date, tz: str) -> str:
    if not isinstance(when, datetime):
        return f"{when:%a %b} {when.day}"
    when = when.astimezone(ZoneInfo(tz))
    return f"{when:%a %b} {when.day} at {when.strftime('%I:%M %p').lstrip('0')}"


def _at(name: str, when: datetime | date | None, place: str, tz: str) -> str:
    place = " ".join((place or "").split())
    return f"“{name}”" + (f" on {_day(when, tz)}" if when is not None else "") + (f", {place}" if place else "")


def shown(event: dict | None, tz: str) -> str:
    """What his calendar shows of an event now, and nothing about how it came to."""
    if event is None or event.get("status") == "cancelled":
        return "Your Gmail calendar doesn't show it now."
    part = event.get("start") or {}
    try:
        when = datetime.fromisoformat(part["dateTime"].replace("Z", "+00:00")) if part.get("dateTime") \
            else date.fromisoformat(part["date"])
    except (AttributeError, KeyError, TypeError, ValueError):
        when = None
    name = (event.get("summary") or "").strip() or "an event with no title"
    return f"Your Gmail calendar shows {_at(name, when, event.get('location'), tz)} now. I'm leaving it as it is."


def _done(inv: Invite, name: str, tz: str) -> str:
    if inv.method == "CANCEL":
        return f"Took off “{name}” from your Gmail calendar: its organizer cancelled it."
    return (f"Moved “{inv.summary or name}” on your Gmail calendar to {_day(inv.start, tz)}: its organizer "
            "updated the invitation.")


def _which(address: str, event: dict) -> dict:
    return {"cal": address, "id": event.get("id"), "etag": event.get("etag")}


def apply(google, address: str, inv: Invite, frm: str, tz: str, authenticated: bool, *, sent: dict | None = None,
          mark: Callable[[dict], None] = lambda sent: None) -> tuple[str, str]:
    """(outcome, a line for him). Outcome: "done", "skipped" (the update doesn't qualify; nothing written), "shown"
    (below), "gone" (a cancel that found the event gone already), "refused" (Google said a clear no: nothing written) or "unknown" (his calendar couldn't be read, or gave no clear yes: to be tried again). authenticated is
    sender()'s third value: an email Gmail doesn't vouch for is turned down before his calendar is even read.

    mark saves the event (_which: its calendar, id and etag) and its name just before the first write, which doesn't go
    if that raises. sent is what it saved, for an update tried before; one with no etag (kept by a release that saved
    nothing, or past its time) is never written. Any other is written again only to that very event at that etag: then
    nothing landed and nobody touched it. Otherwise what happened isn't known, so nothing is written and he is told
    what his calendar shows.
    A guest's reply changes the etag too: he is then told once of an update that could have gone."""
    why = _sender(inv, frm, authenticated)
    if why:
        log.info("invitation update for one event not applied: %s", why)
        return "skipped", ""
    found = google.by_ical_uid(address, inv.uid)
    if found is None:
        return "unknown", ""
    found = [e for e in found if e.get("status") != "cancelled"]
    event = found[0] if found else None
    if sent is not None and not (sent.get("etag") and len(found) == 1
                                 and all(sent.get(k) == v for k, v in _which(address, event).items())):
        if not sent.get("etag") and found and not any(_organizer(e) == frm for e in found):
            return "skipped", ""                   # never checked by the release that kept it
        if any(_sequence(e) > inv.sequence for e in found):
            log.info("invitation update for one event not applied: a newer one is on his calendar")
            return "skipped", ""                   # a newer update is there: this one is no news
        name = sent.get("name") or inv.summary or "an event"
        told = f"“{name}” was cancelled by its organizer." if inv.method == "CANCEL" else \
            f"Its organizer's update puts {_at(inv.summary or name, inv.start, inv.location, tz)}."
        now = shown(event, tz) if len(found) < 2 else \
            "Your Gmail calendar shows more than one event for it now. I'm leaving them as they are."
        return "shown", f"{told} {now}"
    why = "more than one event has its id" if len(found) > 1 else check(inv, frm, event, authenticated)
    if why:
        log.info("invitation update for one event not applied: %s", why)
        return "skipped", ""
    if not event.get("etag"):
        return "unknown", ""                       # nothing to guard the write with
    name = (event.get("summary") or inv.summary or "an event").strip()
    if sent is None:
        mark({**_which(address, event), "name": name})
    if inv.method == "CANCEL":
        out = google.drop(address, event["id"], event["etag"])
    else:
        out = google.change(address, event["id"], _fields(inv), event["etag"])
    if out.kind == "ok":
        return "done", _done(inv, name, tz)
    if inv.method == "CANCEL" and out.status in (404, 410):   # already gone: done, but not by this
        return "gone", f"“{name}” was cancelled by its organizer. {shown(None, tz)}"
    if out.kind != "unknown" and refused(out.status):
        return "refused", (f"Google refused the update to “{inv.summary or name}” from its organizer, so your Gmail "
                           "calendar wasn't changed.")
    return "unknown", ""


def refused(status: int | None) -> bool:
    """A clear no: nothing was written. 401 (the key), 408 (no answer), 412 (changed meanwhile) and 429 (busy) aren't."""
    return status is not None and 400 <= status < 500 and status not in (401, 408, 412, 429)


def _sequence(event: dict) -> int:
    try:
        return int(event.get("sequence") or 0)
    except (TypeError, ValueError):
        return 0

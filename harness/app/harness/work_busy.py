"""When work is busy, for the calendar on his site (0.29.8): moments only, asked of Google by the App itself.

One question to Google's free/busy service for the work calendar's address, over the days site_days.py sends. The answer
holds a start and an end for each busy stretch and nothing else: no title, place, person or id exists in it to read.
The stretches are cut to the days asked, joined where they touch, sorted, and handed to site_days as `work`, with the
time of the answer as `read.work`.

The address is his own setting (the vault's work_mirror text, its "work:" line). It goes to Google in the request's
body and nowhere else: never a log line, an error's words or the ledger.

Its sign-in is a token of its own, for the one scope SCOPE (read-only, busy times), from the same service account key.
The events token (google_cal.SCOPE) is not widened and not shared with it.

A day never looks free because Google didn't say. `read.work` is set only by an answer that was whole: status 200,
this calendar in it with no error of its own, every stretch readable, and at least one. Anything else leaves the last
whole answer standing for STALE, then nothing (read.work null, the page says work's times aren't there):
  - refused: Google names the calendar "notFound", which is what it says of one not shared with the App;
  - empty: no busy time in all the days asked. A work calendar that is truly empty for six weeks can't be told from
    one whose times are hidden, so it is never shown as free;
  - failed: no answer, an error, or an answer that isn't whole.
Refused, empty and no address are asked again once a day; failed after AGAIN. One log line when the kind changes.
Nothing here waits or raises into the sync: asking has a thread of its own, and `latest` only reads what is held.
"""
from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timedelta, timezone
from typing import Callable
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from . import google_cal, workmirror
from .net import REDACT, TransportError

log = logging.getLogger("harness.work_busy")

SCOPE = "https://www.googleapis.com/auth/calendar.freebusy"     # busy times, read-only; no event can be read with it
URL = "https://www.googleapis.com/calendar/v3/freeBusy"
EVERY = timedelta(minutes=15)            # after a whole answer
AGAIN = timedelta(minutes=15)            # after one that failed
DAILY = timedelta(hours=24)              # after refused, empty or no address: sharing doesn't change by the minute
STALE = timedelta(hours=2)               # how long the last whole answer stands while none comes
SPANS_MAX = 1000
TIMEOUT_S = 20
DEAD = timedelta(seconds=4 * TIMEOUT_S)  # an ask still out after twice its two requests' time is given up on
LASTS = {"failed": STALE, "refused": DAILY}      # how long of each is a health item; empty and no address never are
MARGIN = 1                               # days asked past the last one wanted, so the days still held cover a new day
_unread: set[str] = set()                # the kinds of unreadable stretch already logged
SAID = {
    "none": "work's busy times aren't asked for: his settings name no work calendar",
    "refused": "work's busy times aren't on his site: Google shows the App nothing of that calendar (not shared with it); asked again in a day",
    "empty": "work's busy times aren't on his site: Google answered with no busy time in all the days asked, which a "
             "calendar it hides looks like; asked again in a day",
    "failed": "work's busy times couldn't be read; the last ones stand for two hours, and it is tried again quietly",
}


def address_of(settings: str) -> str:
    """The work calendar's address from his settings text, or "" when there is none that can be read."""
    try:
        return workmirror.parse_settings(settings or "").work_address.strip().lower()
    except Exception:                    # noqa: BLE001: settings he is still typing are no address, never an error
        return ""


def _when(text) -> datetime:
    when = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    if when.tzinfo is None:
        raise ValueError("no zone")
    return when.astimezone(timezone.utc)


def spans(busy, start: datetime, end: datetime) -> list[list[str]]:
    """Google's busy list as [[start, end]] moments: cut to the days asked, joined where they touch or overlap, sorted.
    ValueError when any of it can't be read: half a list is never shown."""
    if not isinstance(busy, list):
        raise ValueError("not a list")
    cut = []
    for b in busy:
        if not isinstance(b, dict):
            raise ValueError("not a stretch")
        s, e = max(_when(b.get("start")), start), min(_when(b.get("end")), end)
        if s < e:
            cut.append((s, e))
    joined: list[list[datetime]] = []
    for s, e in sorted(cut):
        if joined and s <= joined[-1][1]:
            joined[-1][1] = max(joined[-1][1], e)
        else:
            joined.append([s, e])
    if len(joined) > SPANS_MAX:
        raise ValueError("too many")
    return [[s.strftime("%Y-%m-%dT%H:%M:%SZ"), e.strftime("%Y-%m-%dT%H:%M:%SZ")] for s, e in joined]


def _minute(when: datetime) -> int:
    return round(when.timestamp() / 60)


def hours(start, end) -> tuple[int, int]:
    """A start and an end, as datetimes or moments, to the minute: what `not_his` matches by."""
    return tuple(_minute(x if isinstance(x, datetime) else _when(x)) for x in (start, end))


def in_days(stretches: list, first, last, zone) -> list:
    """The stretches that touch the days `first`..`last` at home, as the events of those days are chosen.
    ValueError when one can't be read: then nothing says which days it covers."""
    out = []
    for s, e in stretches:
        a, b = _when(s).astimezone(zone).date(), (_when(e) - timedelta(microseconds=1)).astimezone(zone).date()
        if a <= last and b >= first:
            out.append([s, e])
    return out


def not_his(stretches: list, own) -> list:
    """The work stretches that aren't copies of his own events. His work calendar holds his own timed events and
    drives as Busy, so each would show twice. `own`: (start, end) of each of his timed blocks that the script copies
    there and the page shows (site_days chooses them).
    A stretch is a copy when, to the minute, it is exactly one of them, or exactly an unbroken run of several that
    touch or overlap (Google joins those into one). Anything else stays whole: a meeting hidden is worse than a line
    said twice. A real meeting with exactly his event's hours goes too; his own event shows at that time, so the
    time never looks free."""
    mine = sorted((_minute(s), _minute(e)) for s, e in own)
    out = []
    for stretch in stretches:
        try:
            s, e = _minute(_when(stretch[0])), _minute(_when(stretch[1]))
        except (TypeError, ValueError, IndexError, KeyError):
            out.append(stretch)
            continue
        reach = s                            # how far his blocks inside this stretch run from its start, unbroken
        for a, b in mine:
            if a >= s and b <= e and a <= reach:
                reach = max(reach, b)
        if not (s < e and reach == e):
            out.append(stretch)
    return out


def unreadable(kind: str = "") -> None:
    """One log line for each kind of stretch that couldn't be read: work then shows as unread, and this says why.
    With no kind: an answer was read whole, so a kind that comes back is said again."""
    if not kind:
        _unread.clear()
    elif kind not in _unread:
        _unread.add(kind)
        log.warning("work's busy times: a stretch couldn't be read (%s), so none are shown", kind)


def _thread(job: Callable[[], None]) -> None:
    threading.Thread(target=job, name="work-busy", daemon=True).start()


class WorkBusy:
    """`key`: the stored service account key. `settings`: the vault's work_mirror text. `transport`: one to Google's
    hosts that notes nothing (a question is not an outward action)."""

    def __init__(self, transport, key: Callable[[], str], settings: Callable[[], str], *, spawn: Callable = _thread):
        self.transport, self.key, self.settings, self.spawn = transport, key, settings, spawn
        self._lock = threading.Lock()                       # what the sync's thread and the asking one both touch
        self._going: datetime | None = None                 # when the ask now out began
        self._since: tuple[str, datetime] | None = None     # the kind of answer since the last whole one, and from when
        self._next: datetime | None = None
        self._held: tuple | None = None                     # the last whole answer: when, the stretches, its first and last day
        self._asked: tuple | None = None                    # the first and last day of the last ask
        self._kind = ""                                     # what the last try was, for one log line per change
        self._token: tuple[str, str, datetime] | None = None

    def latest(self, now: datetime, tz: str, days: int) -> tuple[str | None, list]:
        """(when work's times were last read whole, the stretches), or (None, []). Never waits and never raises.
        An answer stands only for the days it was asked for: once today or the last day wanted is outside them, work is
        unread and it is asked again at once. Each ask takes MARGIN days more, so a new day at midnight is covered."""
        try:
            first = now.astimezone(ZoneInfo(tz)).replace(hour=0, minute=0, second=0, microsecond=0)
            day, last = first.date(), first.date() + timedelta(days=days - 1)
            covers = lambda span: span is not None and span[0] <= day and last <= span[1]    # noqa: E731
            said = False
            with self._lock:
                if self._going is not None and now < self._going:
                    self._going = now            # the clock went back: the ask is counted from here, never given up for that
                out = self._going is not None and now - self._going < DEAD
                if self._going is not None and not out:
                    # Given up on: a failure like any other, going on since the ask began.
                    said, self._going = self._heard("failed", now, self._going), None
                moved = not covers(self._held and self._held[2]) and not covers(self._asked)
                ask = not out and (moved or self._next is None or not timedelta(0) < self._next - now <= DAILY)
                if ask:
                    self._going, self._asked = now, (day, last + timedelta(days=MARGIN))
                span = self._asked
            if said:
                log.warning(SAID["failed"])
            if ask:
                try:
                    self.spawn(lambda: self._ask(now, first.astimezone(timezone.utc), first + timedelta(days=days + MARGIN), span))
                except BaseException:
                    with self._lock:
                        self._going = None
                    raise
            with self._lock:
                held = self._held
            if held and timedelta(0) <= now - held[0] < STALE and covers(held[2]):
                return held[0].astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), held[1]
        except Exception as e:           # noqa: BLE001: his days go to his site whatever happens here
            log.warning("work's busy times: %s", type(e).__name__)
        return None, []

    def _heard(self, kind: str, now: datetime, began: datetime | None = None) -> bool:
        """Under the lock: what the last try was. A failure's time starts again when its kind changes. True when the
        kind is new, for one log line."""
        self._since = None if kind == "ok" else (kind, self._since[1] if self._since and self._since[0] == kind else began or now)
        self._next = now + (EVERY if kind == "ok" else AGAIN if kind == "failed" else DAILY)
        new, self._kind = kind != self._kind, kind
        return new

    def _ask(self, now: datetime, start: datetime, end: datetime, span: tuple | None = None) -> None:
        kind, found = "failed", None
        try:
            kind, found = self._query(now, start, end.astimezone(timezone.utc))
        except Exception as e:           # noqa: BLE001: the kind of error only; its words could hold the address
            log.debug("work's busy times: %s", type(e).__name__)
        finally:
            with self._lock:
                heard = self._going is now       # not when this ask was given up on and another went after it
                if heard:
                    if kind == "ok":
                        self._held = (now, found, span)
                    elif kind != "failed":
                        self._held = None        # Google said there is nothing to show: the old times don't stand
                    said, self._going = self._heard(kind, now), None
            if heard and said:
                if kind == "ok":
                    log.info("work's busy times are read: %d stretches", len(found))
                else:
                    log.warning(SAID[kind])

    def going(self) -> str | None:
        """The kind of answer since the last whole one, or "". None before the first try since the start: nothing is
        known yet. An item open for one kind says the next in its place."""
        with self._lock:
            return self._since[0] if self._since else "" if self._kind else None

    def trouble(self, now: datetime) -> str | None:
        """"failed" or "refused" once that has gone on for its time in LASTS with no whole answer between; else None."""
        with self._lock:
            since = self._since
        return since[0] if since and since[0] in LASTS and now - since[1] >= LASTS[since[0]] else None

    def address(self) -> str:
        """The work calendar's address, lower-cased, or "": for telling which of his events have work as a guest."""
        try:
            return address_of(self.settings()).strip().lower()
        except Exception:                # noqa: BLE001: settings that can't be read name no guest
            return ""

    def _access(self, now: datetime) -> str | None:
        stored = self.key()
        if not stored:
            return None
        with self._lock:
            token = self._token
        if token and token[0] == stored and token[2] > now:
            return token[1]
        data = json.loads(stored)
        REDACT.register(data["private_key"])
        jwt = google_cal.assertion(data["client_email"], data["private_key"], now, SCOPE)
        r = self.transport.request("POST", google_cal.TOKEN_URL, timeout=TIMEOUT_S,
                                   headers={"Content-Type": "application/x-www-form-urlencoded"},
                                   body=urlencode({"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                                                   "assertion": jwt}).encode("ascii"))
        if r.status != 200:
            return None
        answer = r.json()
        token = answer["access_token"]
        if not isinstance(token, str) or not token:
            return None
        REDACT.register(token)
        with self._lock:
            self._token = (stored, token, now + timedelta(seconds=max(int(answer.get("expires_in", 3600)) - 60, 0)))
        return token

    def _query(self, now: datetime, start: datetime, end: datetime) -> tuple[str, list | None]:
        address = address_of(self.settings())
        if not address:
            return "none", None
        REDACT.register(address)         # should any error's words carry it, the log's filter takes it out
        try:
            token = self._access(now)
            if not token:
                return "failed", None
            moment = "%Y-%m-%dT%H:%M:%SZ"
            r = self.transport.request(
                "POST", URL, timeout=TIMEOUT_S,
                headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
                body=json.dumps({"timeMin": start.strftime(moment), "timeMax": end.strftime(moment),
                                 "items": [{"id": address}]}).encode("utf-8"))
        except TransportError:
            return "failed", None
        if r.status == 401:
            with self._lock:
                self._token = None       # Google no longer takes it: the next ask signs in again
        if r.status != 200:
            return "failed", None
        calendars = r.json().get("calendars")
        mine = [v for k, v in calendars.items() if str(k).lower() == address]
        if len(mine) != 1 or not isinstance(mine[0], dict):
            return "failed", None
        errors = mine[0].get("errors")
        if errors:
            hidden = isinstance(errors, list) and all(isinstance(e, dict) and e.get("reason") == "notFound" for e in errors)
            return ("refused" if hidden else "failed"), None
        found = spans(mine[0].get("busy"), start, end)
        return ("ok", found) if found else ("empty", None)

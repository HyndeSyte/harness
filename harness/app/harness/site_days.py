"""His days ahead, for the calendar on his site (0.29.6): after a plan that changed something, and every 15 minutes, one
signed message to Cain's link, which seals it for his devices. The shape is surface/shared/calendar.ts (DaysAhead);
tests/fixtures/days-ahead.json is one both sides are tested against.

In it: each event of his own and of Family with its title, times and place, that it repeats, that others are on it,
and each drive and school run tied to its event. Never notes, who is on it, links or mail addresses. Real titles go to
the link and nowhere else: nothing here is written down, and a log line holds a count or a kind of error only.

What the App put on a calendar itself is left out by the ledger's ids and the App's own mark on it, never by a title:
the event it was made from is listed, once. An add he asked for (family_adds) carries the mark too, and is listed.
Nothing here can hold up or break the sync: it is put together after the sync's own turn, any error is caught, and
the sending has a thread of its own. An older Cain, or none, gives one log line; it is tried again without another.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Callable
from zoneinfo import ZoneInfo

from .cain_relay import LinkError
from .sync_model import CALENDARS, DRIVE_BACK, DRIVE_THERE, FAMILY, PERSONAL, SCHOOL_DROP, SCHOOL_PICK
from .sync_store import ACTIVE, SHADOW

log = logging.getLogger("harness.site_days")

DAYS = 42                                # today and the 41 days after it
EVERY = timedelta(minutes=15)
AGAIN = timedelta(minutes=5)             # after a send that failed
BYTES_MAX = 64 * 1024                    # calendar.ts: DAYS_BYTES_MAX, EVENTS_MAX, EVENT_TITLE_MAX, PLACE_MAX
EVENTS_MAX, TITLE_MAX, PLACE_MAX = 800, 200, 300
NAMES = {PERSONAL: "me", FAMILY: "family"}
BLOCKS = {DRIVE_THERE: ("drive", "Drive there"), DRIVE_BACK: ("drive", "Drive back"),
          SCHOOL_DROP: ("school", "School drop-off"), SCHOOL_PICK: ("school", "School pickup")}
# What a line can't hold: controls and line ends, a byte order mark (blank to the page), half a character.
_BREAKS = re.compile("[\x00-\x1f\x7f\u2028\u2029\ufeff\ud800-\udfff]+")
_LINKS = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+|\bmailto:\S+|\bwww\.\S+|(?-i:\b[a-z0-9.-]+\.[a-z]{2,6}/\S*)"
                    r"|[\w.+-]+@[\w.-]+\.[a-z]{2,}\b", re.I)


def _line(text: str, most: int) -> str:
    """One line of at most `most` characters, without a link or a mail address."""
    clean = _BREAKS.sub(" ", (text or "")[:2000])
    bare = _LINKS.sub(" ", clean)
    if bare != clean:
        bare = bare.strip(" ,;:|<>([-")
    return " ".join(bare.split())[:most].strip()


def _name(key: str) -> str:
    return hashlib.sha256(f"site-days\n{key}".encode()).hexdigest()[:24]


def _moment(t: datetime) -> str:
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _span(start, end) -> tuple[str, str]:
    if isinstance(start, datetime):
        s = _moment(start)
        return s, max(s, _moment(end))
    return start.isoformat(), max(start + timedelta(days=1), end).isoformat()


def _others(src) -> bool:
    """Whether anyone but him is on it (a room is no one)."""
    people = [*src.attendees, src.organizer] if src.attendees else []
    return any(p and p != src.calendar_name.lower() and not p.endswith("@resource.calendar.google.com") for p in people)


def build(sources: dict, wants: dict, read: dict, *, tz: str, now: datetime, mine: Callable, test: Callable,
          days: int = DAYS) -> tuple[dict, int]:
    """The message, and how many events were left out because they couldn't be put in it. `mine(src)`: a block the App
    made. `test(key)`: the sync's own test. `read`: calendar -> when it was last read whole, or None."""
    zone = ZoneInfo(tz)
    first = now.astimezone(zone).date()
    rows: list[tuple[date, date, dict]] = []             # its first and last day at home, and the event
    bad, seen = 0, set()

    def put(key: str, start, end, title: str, name: str, **more) -> None:
        nonlocal bad
        try:
            s, e = _span(start, end)
            if isinstance(start, datetime):
                a = start.astimezone(zone).date()
                b = max(a, (end - timedelta(microseconds=1)).astimezone(zone).date())
            else:
                a, b = start, date.fromisoformat(e) - timedelta(days=1)
            k = _name(key)
            if b >= first and k not in seen:
                rows.append((a, b, {"k": k, "t": title, "s": s, "e": e, "c": name, **more}))
                seen.add(k)
        except (TypeError, ValueError, OverflowError, AttributeError):
            bad += 1

    for key, src in sources.items():
        if src.cancelled or src.partstat.upper() == "DECLINED" or test(key) or mine(src):
            continue
        place = _line(src.location, PLACE_MAX)
        put(key, src.start, src.end, _line(src.title, TITLE_MAX) or "(no title)", NAMES[src.cal],
            **({"p": place} if place else {}), **({"r": True} if src.inst else {}), **({"g": True} if _others(src) else {}))
    for key, want in wants.items():
        if want.role in BLOCKS and not test(want.source):
            name, title = BLOCKS[want.role]
            put(key, want.start, want.end, title, name, o=_name(want.source))

    rows.sort(key=lambda r: (r[2]["s"] + "\n" + r[2]["k"]))
    while True:
        last = first + timedelta(days=days - 1)
        events = [e for a, _, e in rows if a <= last]
        held = {e["k"] for e in events}
        body = {"v": 1, "made": _moment(now), "tz": tz, "from": first.isoformat(), "to": last.isoformat(),
                "read": {**{NAMES[c]: _moment(read[c]) if read.get(c) else None for c in CALENDARS}, "work": None},
                "events": [{f: v for f, v in e.items() if f != "o" or v in held} for e in events], "work": []}
        # As it is sent, every character beyond ASCII written out: never less than the size the link counts.
        if len(events) <= EVENTS_MAX and len(json.dumps(body)) <= BYTES_MAX:
            return body, bad
        if days == 1:
            raise ValueError("one day over the limit")
        days -= 1


def _thread(job: Callable[[], None]) -> None:
    threading.Thread(target=job, name="site-days", daemon=True).start()


class SiteDays:
    """What the sync calls at the end of each turn. `send`: CainLink.calendar."""

    def __init__(self, sync, send: Callable[[dict], None], *, spawn: Callable = _thread):
        self.sync, self.send, self.spawn = sync, send, spawn
        self._going = False
        self._plan, self._day = None, None       # the plan and the day last put together
        self._sent = ""                          # what went last, without its times of reading
        self._sent_at: datetime | None = None
        self._wait: datetime | None = None       # after a failure: not before this
        self._said = False                       # that failure is logged once

    def look(self, now: datetime) -> None:
        try:
            self._look(now)
        except Exception as e:                   # noqa: BLE001: the sync goes on whatever happens here
            self._failed(now, type(e).__name__)

    def _failed(self, now: datetime, why: str) -> None:
        self._wait = now + AGAIN
        if not self._said:
            self._said = True
            log.warning("his days ahead aren't on their way to his site (%s); tried again quietly", why)

    def _look(self, now: datetime) -> None:
        sync, store = self.sync, self.sync.store
        if self._going or (self._wait is not None and now < self._wait) or store.mode() not in (SHADOW, ACTIVE):
            return
        late = self._sent_at is None or now - self._sent_at >= EVERY
        plan, sources = sync.last_plan, sync.last_sources
        day = now.astimezone(ZoneInfo(sync.tz)).date()
        if plan is self._plan and day == self._day and not late:
            return
        cursors = {c: store.cursor(c) for c in CALENDARS}
        if plan is None:
            # The sync plans nothing until both calendars were read once: until then, what the one read holds.
            if not late or all(c and c.complete for c in cursors.values()):
                return
            plan, sources = sync.plan_now(now)
        read = {c: sync._read_at.get(c) or (datetime.fromisoformat(r.full_at) if r and r.full_at else None)
                for c, r in cursors.items()}
        body, bad = build(sources, plan.wants, read, tz=sync.tz, now=now, mine=self._mine(),
                          test=lambda key: sync.proof is not None and sync.proof.is_test_key(key, sources))
        same = json.dumps({**body, "made": "", "read": [v is not None for v in body["read"].values()]})
        if same == self._sent and not late:
            self._plan, self._day = plan, day
            return
        self._going = True

        def go() -> None:
            try:
                self.send(body)
                if self._said or self._sent_at is None or bad:
                    log.info("his days ahead went to his site: %d events, %d left out", len(body["events"]), bad)
                self._plan, self._day, self._sent = plan, day, same
                self._sent_at, self._wait, self._said = now, None, False
            except LinkError as e:
                self._failed(now, f"the link answered {e.code}" if e.code else "no answer")
            except Exception as e:               # noqa: BLE001
                self._failed(now, type(e).__name__)
            finally:
                self._going = False
        try:
            self.spawn(go)
        except BaseException:
            self._going = False
            raise

    def _mine(self) -> Callable:
        """Whether an event is one the App made from another: the blocks this sync owns, the old copiers' own rows, a
        copy he made by hand that they follow among them, or the App's mark on it."""
        db = self.sync.ledger.db
        ids = {r.ext_id for c in CALENDARS for r in self.sync.store.owned_in(c, live_only=True).values()}
        ids |= {r["event_id"] for r in db.execute("SELECT event_id FROM family_gmail WHERE state='live'")}
        uids = {r["uid"] for r in db.execute("SELECT uid FROM family_copies WHERE state='live' AND uid!=''")}
        asked = {r["uid"] for r in db.execute("SELECT uid FROM family_adds")}
        return lambda s: (s.ext_id in ids or (s.cal == FAMILY and s.uid in uids)
                          or (s.ours and not (s.cal == FAMILY and s.uid in asked)))

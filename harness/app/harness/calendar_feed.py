"""S1: read his calendars, read-only, for the morning digest.

Source: each calendar's secret iCal address from Google Calendar
(Settings > the calendar > Integrate calendar). It is a read-only link by
construction, so no bug here can change his calendar, and no Google
Cloud project, sign-in or refresh token is involved. The address is a
secret: it lives in the vault with the other keys, is registered with
the log redactor before any request, and never appears in an error.

Fetches run in a worker (the controller thread never waits on the
network) every FETCH_EVERY, and once more just before the digest if the
last good read is older than FRESH_FOR. Each feed is its own input, so a
dead feed is named in the digest instead of quietly shrinking the agenda.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import secrets
from concurrent.futures import Executor, Future
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import NamedTuple
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from . import ical, inputs
from .ledger import Ledger
from .net import REDACT, Transport, TransportError

log = logging.getLogger(__name__)

# Google's secret address, and nothing else: the controller only ever
# fetches from calendar.google.com.
URL_RE = re.compile(r"https://calendar\.google\.com/calendar/ical/[A-Za-z0-9._%@+-]{3,200}"
                    r"/private-[0-9a-f]{16,64}/basic\.ics")
MAX_FEEDS = 6
MAX_BYTES = 15 * 1024 * 1024
FETCH_EVERY = timedelta(minutes=30)
FRESH_FOR = timedelta(minutes=10)
MAX_AGE = timedelta(hours=2)          # the digest calls a feed stale after this
TIMEOUT_S = 30
GIVE_UP_AFTER = timedelta(minutes=3)    # a read still running after this is abandoned


def split_urls(value: str) -> list[str]:
    return [u for u in re.split(r"[\s,]+", (value or "").strip()) if u]


def check_urls(value: str) -> str:
    """Normalized form for the vault, or ValueError naming the problem."""
    urls = split_urls(value)
    if not urls:
        raise ValueError("no calendar address")
    if len(urls) > MAX_FEEDS:
        raise ValueError(f"at most {MAX_FEEDS} calendars")
    for u in urls:
        if not URL_RE.fullmatch(u):
            raise ValueError("that isn't a Google Calendar secret iCal address "
                             "(https://calendar.google.com/calendar/ical/.../private-.../basic.ics)")
    if len(set(urls)) != len(urls):
        raise ValueError("the same calendar address is in there twice")
    return " ".join(urls)


def feed_id(url: str) -> str:
    """A stable, non-secret name for a feed in the ledger and the logs."""
    return hashlib.sha256(url.encode()).hexdigest()[:8]


class FeedCoverage(NamedTuple):
    """One calendar address, for the digest and the Harness page."""
    label: str                 # the calendar's own name, the last it was read under; "" before any
    ok_at: datetime | None     # its last good read
    error: str                 # its last failure, in his words
    failing: bool              # down, and not a single blip (inputs.worth_naming)
    name: str                  # its input: calendar:<feed id>


@dataclass
class FeedResult:
    feed: str
    ok: bool
    window: ical.Window | None = None
    error: str = ""
    kind: str = "error"        # a failure's kind for the watch: "unreachable" for no answer (inputs.py)
    day: str = ""              # the local day the window describes
    # The same feed over the mirror's horizon (shadow mode), when asked for.
    ahead: ical.Window | None = None
    ahead_error: str = ""      # why the ahead parse failed; today's window is unaffected
    # The feed's own ahead parse, kept when `ahead` is replaced by a read through Google's API
    # (CalendarFeeds.ahead_from). His own appointments' drives read this one only (family_gmail.py).
    feed_ahead: ical.Window | None = None
    # What the download itself says, for telling a full read from one cut short (family_gmail.py).
    status: int = 0
    size: int = 0              # bytes
    complete: bool = False     # the body ends with END:VCALENDAR
    etag: str = ""
    last_modified: str = ""    # Google's Last-Modified header, as sent (kept, never used for the feed's age)
    read_id: str = field(default_factory=lambda: secrets.token_hex(6))   # this download, and no other
    fetched_at: datetime | None = None   # when this 200 arrived: the feed's age is counted from it
    body_hash: str = ""
    # The body with what changes on every download left out (normalised, below): the same calendar
    # gives the same hash, whatever Google stamped on it this time.
    norm_hash: str = ""
    # Each answer from Google about this read: a new one for the 200 itself, and again for each 304
    # that confirms it, so a 304 counts as another read of the same state (family_gmail.py).
    answer_id: str = field(default_factory=lambda: secrets.token_hex(6))
    raw: str = field(default="", repr=False)   # the body, for anonymised samples in the dry run only


@dataclass
class Snapshot:
    """The last good read of each feed, for one local day."""
    day: str = ""
    feeds: dict[str, FeedResult] = field(default_factory=dict)


# The only response headers the drive dry run logs, each by name: never Location (a redirect can carry
# the feed's secret address), cookies, authorization, or anything else Google adds.
LOGGED_HEADERS = ("etag", "last-modified", "content-length", "content-type", "date", "cache-control")


# Lines Google writes afresh on each download, or that say nothing about the calendar itself.
_VOLATILE = frozenset({"DTSTAMP", "LAST-MODIFIED", "SEQUENCE", "CREATED"})


def normalised(text: str) -> str:
    """A hash of the feed's events with what changes on every download left out: lines unfolded, the
    volatile lines (DTSTAMP and the like, and Google's own X- lines) dropped, and the VEVENTs sorted by
    uid and recurrence id. Two downloads of the same calendar give the same hash."""
    text = re.sub(r"\r?\n[ \t]", "", text)
    events, block = [], None
    for line in text.splitlines():
        bare = line.strip()
        if bare.upper() == "BEGIN:VEVENT":
            block = []
            continue
        if bare.upper() == "END:VEVENT":
            if block is not None:
                fields = {n: v for n, v in ((ln.split(":", 1)[0].split(";", 1)[0].upper(), ln) for ln in block)}
                order = (fields.get("UID", ""), fields.get("RECURRENCE-ID", ""))
                events.append((order, "\n".join(block)))
            block = None
            continue
        if block is None or not bare:
            continue
        name = bare.split(":", 1)[0].split(";", 1)[0].upper()
        if name in _VOLATILE or name.startswith("X-"):
            continue
        block.append(bare)
    return hashlib.sha256("\n\n".join(b for _, b in sorted(events)).encode()).hexdigest()[:32]


def headers_line(status: int, headers: dict) -> str:
    """A response's status and its allowlisted headers (LOGGED_HEADERS), never its body, never the
    request's address."""
    kept = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
    if "etag" in kept:                           # free text from the server: a short fingerprint, never raw
        kept["etag"] = etag_print(kept["etag"])
    parts = [f"{name}: {' '.join(kept[name].split())[:300]}" for name in LOGGED_HEADERS if name in kept]
    return f"{status}; " + "; ".join(parts)


def etag_print(etag: str) -> str:
    """An ETag as the log shows it: the first 8 hex digits of its SHA-256."""
    return hashlib.sha256(str(etag).encode()).hexdigest()[:8]


def host_of(url: str) -> str:
    """The host alone, for a log line: never the path or the query, where a feed's secret is."""
    try:
        return urlsplit(url).hostname or "?"
    except ValueError:
        return "?"


def fetch_one(transport: Transport, url: str, *, start: datetime, end: datetime,
              tz: str, ahead_until: datetime | None = None, log_headers: bool = False) -> FeedResult:
    fid = feed_id(url)
    REDACT.register(url, url.rsplit("/", 2)[-2])          # the address and its private part
    try:
        resp = transport.request("GET", url, headers={"accept": "text/calendar"},
                                 timeout=TIMEOUT_S)
    except TransportError as e:
        log.info("calendar %s: no answer from %s (%s)", fid[:4], host_of(url), e.kind)
        return FeedResult(fid, False, error="couldn't reach Google", kind="unreachable")
    except Exception as e:                       # whatever its text says (an address, say), only its type
        log.info("calendar %s: no answer from %s (%s)", fid[:4], host_of(url), type(e).__name__)
        return FeedResult(fid, False, error="couldn't reach Google", kind="unreachable")
    if log_headers:                              # the drive dry run: each answer's headers, for later
        log.info("calendar %s: headers %s", fid[:4], headers_line(resp.status, resp.headers or {}))
    if resp.status != 200:
        log.info("calendar %s: %s answered %s", fid[:4], host_of(url), resp.status)
    if resp.status == 304:
        # Not modified: the last full read again. No new evidence, and no new download time.
        return FeedResult(fid, False, error="not modified", kind="not_modified", status=304)
    if resp.status >= 500 or resp.status in (408, 429):
        return FeedResult(fid, False, error="Google isn't answering right now", kind="unreachable")
    if resp.status == 404:
        return FeedResult(fid, False, error="Google says this address doesn't exist "
                                           "(was it reset?)")
    if resp.status in (401, 403):
        return FeedResult(fid, False, error="Google refused this address")
    if resp.status != 200:
        return FeedResult(fid, False, error="Google answered with an error")
    if len(resp.body) > MAX_BYTES:
        return FeedResult(fid, False, error="the calendar is larger than this reads")
    headers = resp.headers or {}
    etag, modified = str(headers.get("etag", ""))[:200], str(headers.get("last-modified", ""))[:100]
    text = resp.body.decode("utf-8", "replace").lstrip("\ufeff")
    if "BEGIN:VCALENDAR" not in text[:2000]:
        return FeedResult(fid, False, error="the answer wasn't a calendar")
    if "END:VCALENDAR" not in text[-2000:]:
        return FeedResult(fid, False, error="the calendar arrived cut off")
    try:
        w = ical.window(text, start=start, end=end, tz=tz, fallback_name=f"Calendar {fid[:4]}",
                       start_month=True)
    except Exception as e:                       # a parser bug must not kill the loop
        log.info("calendar %s: couldn't read it (%s)", fid[:4], type(e).__name__)
        return FeedResult(fid, False, error="couldn't read the calendar")
    # The mirror's longer window is parsed on its own: whatever goes wrong
    # there leaves it unread for the shadow and never touches today's agenda.
    ahead, ahead_error = None, ""
    if ahead_until is not None and ahead_until > end:
        try:
            ahead = ical.window(text, start=start, end=ahead_until, tz=tz,
                                fallback_name=f"Calendar {fid[:4]}", start_month=True)
        except Exception as e:
            ahead_error = type(e).__name__
    return FeedResult(fid, True, window=w,
                      day=start.astimezone(ZoneInfo(tz)).date().isoformat(), ahead=ahead,
                      ahead_error=ahead_error, feed_ahead=ahead, status=resp.status, size=len(resp.body),
                      complete=text.rstrip().endswith("END:VCALENDAR"), etag=etag, last_modified=modified,
                      body_hash=hashlib.sha256(resp.body).hexdigest()[:32], norm_hash=normalised(text), raw=text)


MONTH_SAID = "sync_month_said"        # ["address|UID"]: the yearly events with no month he was told about


def note_month_open(ledger: Ledger, found: dict[str, tuple], where: str) -> None:
    """Each yearly event on that calendar that names no month (ical.month_unnamed), "address|UID" to its title and first
    day, noted once ever for the next daily summary (SyncEngine.digest_line)."""
    try:
        said = list(json.loads(ledger.get_meta(MONTH_SAID) or "[]"))
    except (ValueError, TypeError):
        said = []
    new = sorted(set(found) - set(said))
    if not new:
        return
    with ledger.tx() as db:
        ledger.set_meta(MONTH_SAID, json.dumps(said + new), db)
        for rid in new:
            title, first = found[rid]
            ledger.event("sync_month_unnamed", {"title": title, "month": f"{first:%B}", "on": where}, db=db)


def today_bounds(now: datetime, tz: str) -> tuple[datetime, datetime, str]:
    local = ZoneInfo(tz)
    d = now.astimezone(local).date()
    start = datetime.combine(d, datetime.min.time(), tzinfo=local)
    end = datetime.combine(d + timedelta(days=1), datetime.min.time(), tzinfo=local)
    return start, end, d.isoformat()


class CalendarFeeds:
    """Owned by the controller thread; fetches happen in workers."""

    def __init__(self, ledger: Ledger, transport: Transport, executor: Executor,
                 urls_fn, tz: str, *, ahead_days: int = 0, ahead_when=None, ahead_from=None,
                 headers_fn=lambda: False):
        self.ledger = ledger
        # Called at each read: True logs each answer's headers (names and values, no body). On while
        # the drive dry run is (family_gmail.py), for fixtures later.
        self.headers_fn = headers_fn
        # (address, start, until) -> Window or None: his Gmail calendar read now, in place of the
        # feed's cached copy for the days ahead. None, or no answer, keeps the feed's.
        self.ahead_from = ahead_from
        self.ahead_days = ahead_days       # > 0: each read also parses this far ahead
        # Called at each read: False skips the ahead parse (no mirror settings
        # entered). None: always parse ahead when ahead_days > 0.
        self.ahead_when = ahead_when
        self.transport = transport
        self.executor = executor
        self.urls_fn = urls_fn
        self.tz = tz
        self.snapshot = Snapshot()
        self._futures: dict[str, Future] = {}
        self._started_at: dict[str, datetime] = {}
        self._last_start: datetime | None = None
        self._pre_digest_day: str | None = None
        self.generation = 0            # bumps whenever a read lands (ok or not)
        self._soon: datetime | None = None   # a read asked for before the usual time

    # -- what the controller calls -------------------------------------------------
    def urls(self) -> list[str]:
        return split_urls(self.urls_fn() or "")

    @property
    def configured(self) -> bool:
        return bool(self.urls())

    @property
    def pending(self) -> bool:
        return bool(self._futures)

    def maybe_start(self, *, before_digest: bool = False) -> None:
        if not self.configured or self._futures:
            return
        now = self.ledger.now()
        if before_digest:
            # One extra read per morning, not a retry loop against Google.
            _, _, day = today_bounds(now, self.tz)
            if self._pre_digest_day == day or self._fresh(now, FRESH_FOR):
                return
            self._pre_digest_day = day
        elif self._soon is not None and now >= self._soon:
            pass
        elif self._last_start and now - self._last_start < FETCH_EVERY:
            return
        self.start()

    def _log_headers(self) -> bool:
        try:
            return bool(self.headers_fn())
        except Exception:
            return False

    def _read(self, url: str, start: datetime, end: datetime, ahead_until: datetime | None,
              log_headers: bool = False) -> FeedResult:
        """In a worker: a slow answer from Google never holds up his chat."""
        res = fetch_one(self.transport, url, start=start, end=end, tz=self.tz, ahead_until=ahead_until,
                        log_headers=log_headers)
        if ahead_until is not None:
            self._fresh_ahead(res, (start, ahead_until))
        return res

    def _fresh_ahead(self, res: FeedResult, span: tuple[datetime, datetime]) -> None:
        if self.ahead_from is None or not res.ok or res.ahead is None or res.window is None \
                or not res.window.calendar.casefold().endswith("@gmail.com"):
            return
        try:
            fresh = self.ahead_from(res.window.calendar, *span)
        except Exception as e:                     # the feed's copy stands
            log.warning("gmail read failed: %s", type(e).__name__)
            fresh = None
        if fresh is not None:
            res.ahead = fresh
            log.info("gmail read through google: %d events, %d unreadable", len(fresh.occurrences),
                     fresh.unreadable)
        else:
            # Google's own read may have shown a yearly event with no month in months the feed leaves out: standing in
            # for it, the feed isn't the whole calendar, so nothing comes off for being absent from it.
            if res.ahead.month_open:
                res.ahead = replace(res.ahead, unreadable=res.ahead.unreadable + len(res.ahead.month_open))
            log.info("gmail read through google: none, the feed stands")

    def read_soon(self, after: timedelta = timedelta(0)) -> None:
        """He changed something, or a removal waits on a second look: read then, not at the usual
        time. A read already going started before this, so another follows it."""
        at = self.ledger.now() + after
        if self._soon is None or at < self._soon:
            self._soon = at

    def start(self) -> None:
        now = self.ledger.now()
        self._last_start = now
        if self._soon is not None and self._soon <= now:
            self._soon = None
        start, end, _ = today_bounds(now, self.tz)
        ahead_until = (start + timedelta(days=self.ahead_days + 1)
                       if self.ahead_days and self._want_ahead() else None)
        for url in self.urls():
            fid = feed_id(url)
            if fid in self._futures:
                continue
            self._futures[fid] = self.executor.submit(self._read, url, start, end, ahead_until,
                                                      self._log_headers())
            self._started_at[fid] = now

    def collect(self) -> None:
        _, _, day = today_bounds(self.ledger.now(), self.tz)
        if self.snapshot.day != day:
            self.snapshot = Snapshot(day=day)          # yesterday's agenda is not today's
        live = {feed_id(u) for u in self.urls()}
        for fid in list(self.snapshot.feeds):
            if fid not in live:
                del self.snapshot.feeds[fid]           # a removed calendar is forgotten
        now = self.ledger.now()
        for fid, fut in list(self._futures.items()):
            if not fut.done():
                if now - self._started_at.get(fid, now) > GIVE_UP_AFTER:
                    # A trickling connection can outlive every socket timeout.
                    # Stop waiting for it; its result, if it ever comes, is dropped.
                    fut.cancel()
                    del self._futures[fid]
                    if fid in live:
                        self.ledger.input_failed(f"calendar:{fid}", "the read took too long", "unreachable")
                continue
            del self._futures[fid]
            self.generation += 1
            try:
                res: FeedResult = fut.result()
            except Exception as e:
                log.info("calendar %s: the read stopped (%s)", fid[:4], type(e).__name__)
                res = FeedResult(fid, False, error="the read stopped on an unexpected problem")
            if fid not in live:
                continue
            if res.kind == "not_modified" and fid in self.snapshot.feeds:
                # Google says nothing changed: the last full read stands as it was, with its own
                # download time. It isn't a new download, but it is another answer confirming that
                # state (an anomaly's evidence counts it: family_gmail.py).
                self.snapshot.feeds[fid].answer_id = secrets.token_hex(6)
                self.ledger.input_ok(f"calendar:{fid}", label=self.snapshot.feeds[fid].window.calendar
                                     if self.snapshot.feeds[fid].window else "")
                continue
            if res.ok:
                res.fetched_at = now
                # Its own name kept too, for his messages after midnight or a restart.
                self.ledger.input_ok(f"calendar:{fid}", label=res.window.calendar if res.window else "")
                # Each download's ETag and Last-Modified, as Google sent them: the feed is Google's
                # cache, and these say how old it is.
                with self.ledger.tx() as db:
                    self.ledger.set_meta(f"calendar_headers:{fid}", json.dumps(
                        {"etag": res.etag, "last_modified": res.last_modified, "size": res.size,
                         "at": now.isoformat()}), db)
                if res.ahead_error:
                    with self.ledger.tx() as db:
                        self.ledger.event("calendar_ahead_failed",
                                          {"feed": fid, "error": res.ahead_error}, db=db)
                if res.window is not None:
                    name = res.window.calendar
                    note_month_open(self.ledger, {f"{fid}|{u}": (t, d) for u, t, d in res.window.month_open},
                                    "your Gmail calendar" if "@" in name else name)
                if res.window is not None and res.day == day:
                    # A read that started yesterday describes yesterday.
                    self.snapshot.feeds[fid] = res
            else:
                self.ledger.input_failed(f"calendar:{fid}", res.error, res.kind)
                prev = self.snapshot.feeds.get(fid)
                if prev is not None:
                    # Today's agenda keeps the last good read; the mirror's
                    # ahead window does not: a feed whose latest read failed
                    # is unread for the shadow (no delete from stale data).
                    prev.ahead = None
                    prev.feed_ahead = None

    def _want_ahead(self) -> bool:
        if self.ahead_when is None:
            return True
        try:
            return bool(self.ahead_when())
        except Exception:                       # unknown: today's read is what matters
            return False

    def _fresh(self, now: datetime, within: timedelta) -> bool:
        rows = self.ledger.inputs()
        for url in self.urls():
            row = rows.get(f"calendar:{feed_id(url)}")
            if row is None or not row["last_success_at"]:
                return False
            if now - datetime.fromisoformat(row["last_success_at"]) > within:
                return False
        return True

    # -- for the digest -----------------------------------------------------------------
    def coverage(self) -> list[FeedCoverage]:
        """Each configured feed: its name, last good read, last failure, and whether it's failing."""
        rows = self.ledger.inputs()
        out = []
        for name, label in self.inputs(rows):
            row = rows.get(name)
            ok_at = (datetime.fromisoformat(row["last_success_at"])
                     if row is not None and row["last_success_at"] else None)
            err = row["last_error"] if row is not None and row["last_error"] else ""
            out.append(FeedCoverage(label, ok_at, err, row is not None and inputs.worth_naming(row), name))
        return out

    def inputs(self, rows: dict | None = None) -> list[tuple[str, str]]:
        """(input name, label) per configured feed: its own name from today's read, else the last
        one it was read under, else "" (his messages say "one of your calendars")."""
        rows = self.ledger.inputs() if rows is None else rows
        out = []
        for url in self.urls():
            fid = feed_id(url)
            res = self.snapshot.feeds.get(fid)
            row = rows.get(f"calendar:{fid}")
            out.append((f"calendar:{fid}", res.window.calendar if res and res.window
                        else row["label"] if row is not None else ""))
        return out

    def agenda(self, day: str) -> tuple[list[ical.Occurrence], int, int, int]:
        """(today's occurrences from every feed read today, unreadable
        count, feeds read today, feeds configured)."""
        if self.snapshot.day != day:
            return [], 0, 0, len(self.urls())
        occ: list[ical.Occurrence] = []
        unreadable = 0
        for res in self.snapshot.feeds.values():
            occ += res.window.occurrences
            unreadable += res.window.unreadable
        return occ, unreadable, len(self.snapshot.feeds), len(self.urls())

    # -- for the mirror's shadow run ----------------------------------------------------
    def ahead(self, day: str) -> tuple[list[ical.Occurrence], int, int, int]:
        """(occurrences over the ahead window from every feed read today,
        unreadable count, feeds read today with an ahead window, feeds
        configured). Only feeds read today count: an older read is unread."""
        if self.snapshot.day != day or not self.ahead_days:
            return [], 0, 0, len(self.urls())
        occ: list[ical.Occurrence] = []
        unreadable = read = 0
        for res in self.snapshot.feeds.values():
            if res.ahead is None:
                continue
            read += 1
            occ += res.ahead.occurrences
            unreadable += res.ahead.unreadable
        return occ, unreadable, read, len(self.urls())

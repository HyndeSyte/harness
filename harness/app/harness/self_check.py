"""The check after every install, run by the specialist itself (0.25.0).

Until 0.24.x an update held every calendar change until a smoke run Cain started had passed on the owner's real
calendars, and that run needed his tap on Start step N and Approve for each of about a dozen steps, then Turn on.
He rejected that: an update must not stop what worked before, and the check must not need him. So the install
(migrate.install) records a check here, and on the next ticks the specialist runs it by itself, with no card and
no tap, on each calendar in turn:

  * on its own throwaway test events, titled "Smoke test: ..." and tagged with the check's id and a nonce of their
    own (the same private property, or X- line, the smoke run used), at 3 AM on days with nothing else on them;
  * the same steps the checklist had: an add, a move and its undo, a move whose event changed after its version
    was read (nothing is sent), a removal, a move of one day of a throwaway repeating event, and two days of one
    series taken off, each sent with the version just read (If-Match, or a read-compare-write where the calendar
    gives only weak versions, as calendar_change._send_guard does) and read back exactly; then the conformance
    item (calendar_change.conformance, quiet: kept on the gate, nothing said);
  * then every test event is removed with its version and read back gone.

A full pass on a calendar opens that calendar's gate by itself (its verified mark, as the smoke run's evidence
set it), and once every calendar has passed, the no-card paths he had on before the update come back as they were.
Held requests then come back on fresh cards as before (calendar_change.release_held).

He sees nothing of it, pass or fail: no test run, no card, no message. A request of his that arrives while the
check still holds its calendar is held quietly (no "waiting for the check" card) and comes back on a fresh card
once it passes. A failure (the calendar answered, and not as it must) keeps that calendar held, takes the test
events off, and sends exactly one line to Cain through his link (/relay) naming the calendar and the step; Cain
fixes it through a Build. A request of his held on a calendar whose check failed gets Cain one line too, so Cain
can tell him in one plain line that it can't be done for now. A calendar that doesn't answer is never a pass: the
check tries again by itself (RETRY_S), and only after SILENT_FOR without an answer does Cain get one line saying
so. The Ship run reads the App's log for the outcome (LOG lines, RELEASING.md "Ship").

Every real write keeps its safety checks: this module writes only to events it created, each recorded in the
ledger before its write goes out (LEFT), so one an interrupted check left behind is taken off at a later tick,
and only while it still carries this check's tag and nonce.
"""
from __future__ import annotations

import json
import logging
import secrets
from datetime import date, datetime, time as dtime, timedelta, timezone
from typing import Callable
from zoneinfo import ZoneInfo

from . import calendar_change as cal
from . import ical, ics_edit, render
from .ledger import Ledger, iso

log = logging.getLogger("harness.self_check")

RECORD = "calendar_self_check"          # {"id", "version", "build", "at", "fast_path_before", "calendars", "done"}
LEFT = "calendar_self_check_left"       # [{"cal", "ident", "tag", "nonce", "at"}]: test events not yet shown gone
RELAY = "calendar_self_check_relay"     # [{"key", "text", "at"}]: lines for Cain the link hasn't taken yet
QUIET = "calendar_self_check_quiet:"    # + job id: a request of his held quietly while the check holds its calendar
RETRY_S = (60, 120, 300, 600, 900, 1800, 3600)   # after no answer: then hourly
SILENT_FOR = timedelta(hours=6)         # no answer this long: Cain gets one line (the check keeps trying)
SWEEP_EVERY = timedelta(minutes=10)     # test events left behind are tried again this often
STEPS = ("slot", "add", "move", "undo", "stale", "remove", "series_move", "series_days", "conformance", "cleanup")
STEP_WORDS = {"slot": "finding a free time for its test events", "add": "add", "move": "move",
              "undo": "undo of the move", "stale": "move of an event changed after its version was read",
              "remove": "removal", "series_move": "move of one day of a repeating event",
              "series_days": "removal of two days of a repeating event", "conformance": "conformance item",
              "cleanup": "taking its test events off", "setup": "reaching the calendar"}
FIRST_DAY = 21                          # the test events go this many days ahead, at TEST_HOUR, on free days
TEST_HOUR = 3
SLOT_TRIES = 8                          # a week later each time, if those days aren't free
LOG = "check after install"             # every outcome line starts with this, for the Ship run


class NoAnswer(Exception):
    """The calendar didn't answer (or answered only that it's busy): retried, never a pass."""

    def __init__(self, step: str, why: str):
        super().__init__(f"{step}: {why}")
        self.step, self.why = step, why


class Failed(Exception):
    """The calendar answered, and not as it must: the check failed there."""

    def __init__(self, step: str, why: str):
        super().__init__(f"{step}: {why}")
        self.step, self.why = step, why


def record(ledger: Ledger) -> dict:
    return cal._meta_json(ledger, RECORD)


def governs(ledger: Ledger) -> bool:
    """Whether the check after the latest install still holds a calendar: recorded, not finished. While it does,
    requests for a held calendar are held quietly and nothing about the check reaches him."""
    rec = record(ledger)
    return bool(rec.get("id")) and not rec.get("done")


def start(ledger: Ledger, version: str, build: str, fast_path_before: dict, db) -> dict:
    """At install (migrate.install, in its transaction): a new check, every calendar pending, with what the no-card
    paths were before the update, to put back once every calendar passed. A check from an earlier install ends
    here; its test events stay in LEFT until they're shown gone."""
    now = iso(ledger.now())
    rec = {"id": secrets.token_hex(6), "version": version, "build": build, "at": now,
           "fast_path_before": fast_path_before if fast_path_before.get("on") is True else {},
           "calendars": {p: {"state": "pending", "tries": 0, "next": now} for p in cal.SMOKE_PROVIDERS},
           "done": ""}
    ledger.set_meta(RECORD, json.dumps(rec), db)
    ledger.event("calendar_self_check_start", {"id": rec["id"], "version": version}, db=db)
    return rec


def _answer(step: str, out, what: str) -> None:
    """A write's answer: nothing when it went through; NoAnswer when the calendar didn't answer or was busy;
    Failed for any other answer."""
    kind, status = getattr(out, "kind", ""), getattr(out, "status", None)
    if kind == "ok":
        return
    if kind == "unknown" or (kind == "failed" and status is None) or status in (408, 429) \
            or (status is not None and status >= 500):
        raise NoAnswer(step, f"{what} got no clear answer")
    raise Failed(step, cal._out_words(out, what))


def _guard(etag: str | None) -> str | None:
    """The If-Match sent, as calendar_change._send_guard sends it: the version just read when it's strong; a weak
    or missing one goes as a read-compare-write (the read just before was compared), with none."""
    return etag if etag and not cal._weak(etag) else None


class _Gmail:
    """His Gmail calendar, through the specialist's own client (google_cal)."""
    name = "gmail"

    def __init__(self, check: "SelfCheck", tag: str, nonce: str):
        self.cc, self.check, self.tag, self.nonce = check.cc, check, tag, nonce
        self.address = check.cc._gmail_address()
        self.touched: list[str] = []          # days of a series read by their own id

    def ident(self) -> str:
        return "cm" + secrets.token_hex(16)

    def free(self, step: str, start: datetime, end: datetime) -> bool:
        got = self.cc.google.events_between(self.address, start, end)
        if got is None:
            raise NoAnswer(step, "its events couldn't be read")
        return not [e for e in got if e.get("status") != "cancelled"]

    def _side(self, t: datetime) -> dict:
        return {k: v for k, v in self.cc._gmail_side(t).items() if v}

    def add(self, step: str, ident: str, title: str, start: datetime, end: datetime, rule: str = "") -> None:
        body = {"id": ident, "summary": title, "status": "confirmed", "transparency": "transparent",
                "start": self._side(start), "end": self._side(end),
                "extendedProperties": {"private": {cal.SMOKE_PROP: self.tag, cal.SMOKE_NONCE_PROP: self.nonce}}}
        if rule:
            body["recurrence"] = [f"RRULE:{rule}"]
        _answer(step, self.cc.google.insert(self.address, body), "the add")

    def read(self, step: str, ident: str) -> tuple[str, str, dict | None]:
        """("ok", version, the event) or ("gone", "", None)."""
        kind, ev = self.cc.google.look(self.address, ident)
        if kind == "unknown":
            raise NoAnswer(step, "a read of its test event got no answer")
        if kind == "gone" or (ev or {}).get("status") == "cancelled":
            return "gone", "", None
        return "ok", str((ev or {}).get("etag") or ""), ev

    def tagged(self, ev: dict | None) -> bool:
        tags = ((ev or {}).get("extendedProperties") or {}).get("private") or {}
        return tags.get(cal.SMOKE_PROP) == self.tag and tags.get(cal.SMOKE_NONCE_PROP) == self.nonce

    def times(self, ev: dict) -> tuple[datetime, datetime] | None:
        try:
            return (datetime.fromisoformat(ev["start"]["dateTime"]), datetime.fromisoformat(ev["end"]["dateTime"]))
        except (KeyError, TypeError, ValueError):
            return None

    def title(self, ev: dict) -> str:
        return str(ev.get("summary") or "")

    def move(self, step: str, ident: str, etag: str, start: datetime, end: datetime) -> None:
        _answer(step, self.cc.google.change(self.address, ident, {"start": self._side(start), "end": self._side(end)},
                                            _guard(etag)), "the move")

    def note(self, step: str, ident: str, etag: str, end: datetime) -> None:
        """Someone else's edit, standing in for one made in the calendar app: its end 15 minutes later."""
        _answer(step, self.cc.google.change(self.address, ident, {"end": self._side(end)}, _guard(etag)),
                "the edit made in between")

    def remove(self, step: str, ident: str, etag: str) -> None:
        _answer(step, self.cc.google.drop(self.address, ident, _guard(etag)), "the removal")

    # one day of a series, by Google's own instance id (its original start, in UTC)
    def day(self, series: str, first: datetime) -> str:
        ident = f"{series}_{first.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}"
        if ident not in self.touched:
            self.touched.append(ident)
        return ident

    def day_times(self, step: str, series: str, first: datetime) -> tuple[str, str, tuple | None]:
        state, etag, ev = self.read(step, self.day(series, first))
        return state, etag, (self.times(ev) if ev else None)

    def move_day(self, step: str, series: str, first: datetime, etag: str, start: datetime, end: datetime) -> None:
        self.move(step, self.day(series, first), etag, start, end)

    def remove_day(self, step: str, series: str, first: datetime, etag: str) -> None:
        self.remove(step, self.day(series, first), etag)

    def clear_order(self, idents: list[str]) -> list[str]:
        """The days of a series read by their own id go first, then the events themselves."""
        return [x for x in self.touched if x.rsplit("_", 1)[0] in idents] + idents


class _Family:
    """The Family calendar, through the specialist's own CalDAV client and its edit builders (ics_edit)."""
    name = "family"

    def __init__(self, check: "SelfCheck", tag: str, nonce: str):
        self.cc, self.check, self.tag, self.nonce = check.cc, check, tag, nonce
        self.client = check.cc.client
        self.bodies: dict[str, str] = {}

    def ident(self) -> str:
        return self.client.href_for("hm-" + secrets.token_hex(16))

    def free(self, step: str, start: datetime, end: datetime) -> bool:
        got = self.client.items_between(start, end, self.cc.tz, fresh=True)
        if got is None:
            raise NoAnswer(step, "its events couldn't be read")
        return not got.items

    def add(self, step: str, ident: str, title: str, start: datetime, end: datetime, rule: str = "") -> None:
        uid = ident.rsplit("/", 1)[-1].removesuffix(".ics")
        body = ics_edit.build(uid, title, start, end, "", rule, self.cc.tz, self.check.ledger.now()).replace(
            "END:VEVENT", f"X-HARNESS-SMOKE:{self.tag}\r\nX-HARNESS-SMOKE-NONCE:{self.nonce}\r\nEND:VEVENT", 1)
        _answer(step, self.client.put_new(ident, body), "the add")

    def read(self, step: str, ident: str) -> tuple[str, str, str | None]:
        back, body = self.client.fetch(ident)
        if back.kind == "gone":
            return "gone", "", None
        if back.kind != "ok":
            _answer(step, back, "a read of its test event")
        if "END:VEVENT" not in (body or ""):
            raise Failed(step, "its test event read back with no event in it")
        self.bodies[ident] = body
        return "ok", str(back.etag or ""), body

    def tagged(self, body: str | None) -> bool:
        flat = (body or "").replace("\r\n", "\n")
        return f"X-HARNESS-SMOKE:{self.tag}\n" in flat + "\n" and f"X-HARNESS-SMOKE-NONCE:{self.nonce}" in flat

    def _occ(self, body: str, around: datetime) -> list[ical.Occurrence]:
        return self.cc._occurrences(body, around - timedelta(days=2), around + timedelta(days=6))

    def times(self, body: str, around: datetime | None = None) -> tuple[datetime, datetime] | None:
        got = [o for o in self._occ(body, around or self.check.slot) if not o.instance]
        return (got[0].start, got[0].end) if len(got) == 1 else None

    def title(self, body: str) -> str:
        got = self._occ(body, self.check.slot)
        return got[0].summary if got else ""

    def move(self, step: str, ident: str, etag: str, start: datetime, end: datetime) -> None:
        new = ics_edit.move_one(self.bodies[ident], start, end, self.cc.tz, self.check.ledger.now())
        _answer(step, self.client.replace(ident, _guard(etag), new), "the move")

    def note(self, step: str, ident: str, etag: str, end: datetime) -> None:
        start, _ = self.times(self.bodies[ident])
        new = ics_edit.move_one(self.bodies[ident], start, end, self.cc.tz, self.check.ledger.now())
        _answer(step, self.client.replace(ident, _guard(etag), new), "the edit made in between")

    def remove(self, step: str, ident: str, etag: str) -> None:
        _answer(step, self.client.remove_at(ident, _guard(etag)), "the removal")

    def day_times(self, step: str, series: str, first: datetime) -> tuple[str, str, tuple | None]:
        state, etag, body = self.read(step, series)
        if state != "ok":
            return state, etag, None
        key = ical._key(first)
        got = [o for o in self._occ(body, first) if o.instance == key]
        return ("ok", etag, (got[0].start, got[0].end)) if got else ("gone", etag, None)

    def move_day(self, step: str, series: str, first: datetime, etag: str, start: datetime, end: datetime) -> None:
        new = ics_edit.move_day(self.bodies[series], ical._key(first), start, end, self.cc.tz,
                                self.check.ledger.now())
        _answer(step, self.client.replace(series, _guard(etag), new), "the move of one day")

    def remove_day(self, step: str, series: str, first: datetime, etag: str) -> None:
        new = ics_edit.remove_days(self.bodies[series], [ical._key(first)], self.cc.tz, self.check.ledger.now())
        _answer(step, self.client.replace(series, _guard(etag), new), "the removal of one day")

    def clear_order(self, idents: list[str]) -> list[str]:
        return idents


class SelfCheck:
    def __init__(self, ledger: Ledger, cc):
        self.ledger, self.cc = ledger, cc
        # A line for Cain through his link (LinkChat.relay); the controller sets it. Lines wait in RELAY till then.
        self.relay: Callable[[str], None] | None = None
        self.slot: datetime = datetime.now(timezone.utc)

    # -- each tick (calendar_change.run_pending, before held requests are let go) ------------------------------------
    def tend(self, *, paused: bool) -> None:
        self.flush()
        if not governs(self.ledger):
            return
        if paused or self.cc.enabled() is False:
            return                                    # his Stop, or calendar changes switched off: nothing is written
        self.sweep()
        rec = record(self.ledger)
        now = self.ledger.now()
        for provider in cal.SMOKE_PROVIDERS:
            st = (rec.get("calendars") or {}).get(provider) or {}
            if st.get("state") not in ("pending", "waiting"):
                continue
            try:
                due = now >= datetime.fromisoformat(st.get("next") or rec["at"])
            except (KeyError, TypeError, ValueError):
                due = True
            if due:
                self._run(provider)
                break                                 # one calendar a tick, so the loop's beat stays steady
        self._maybe_finish()
        self.flush()

    def _maybe_finish(self) -> None:
        """Every calendar passed (one that isn't set up is skipped), or was opened by hand since: the check is over.
        The no-card paths he had on before the update come back only when every calendar that's set up passed."""
        rec = record(self.ledger)
        if not rec.get("id") or rec.get("done"):
            return
        states = {p: ((rec.get("calendars") or {}).get(p) or {}).get("state") for p in cal.SMOKE_PROVIDERS}
        passed = all(s in ("passed", "skipped") for s in states.values()) and "passed" in states.values()
        if not passed and cal.closed_providers(self.ledger):
            return
        before = rec.get("fast_path_before") or {}
        rec["done"] = iso(self.ledger.now())
        with self.ledger.tx() as db:
            self.ledger.set_meta(RECORD, json.dumps(rec), db)
            restored = False
            now = cal.fast_path(self.ledger)
            # Only as the install left it: a Turn off (his, or Cain's fastpath off) since then stands.
            if passed and before.get("on") is True and now.get("on") is not True and now.get("by") in ("install", ""):
                cal.set_fast_path(self.ledger, True, before.get("smoke", ""), by="self_check", db=db)
                restored = True
            self.ledger.event("calendar_self_check_done", {"id": rec["id"], "passed": passed,
                                                           "restored": restored}, db=db)
        log.info("%s %s: %s; the no-card paths are %s", LOG, rec.get("version", ""),
                 ("passed on every calendar" if "skipped" not in states.values() else
                  "passed on every calendar that's set up") if passed else "over (a calendar was opened by hand)",
                 "back on, as before the update" if restored else
                 ("off, as before the update" if passed else "off until a check passes everywhere"))

    # -- one calendar ----------------------------------------------------------------------------------------------
    def _run(self, provider: str) -> None:
        rec = record(self.ledger)
        name = cal.provider_name(provider)
        nonce = secrets.token_hex(8)
        if not self._set_up(provider):
            # Nothing can be written there, so there's nothing to check: its cards stay held, and it doesn't
            # keep the other calendar's pass from putting the no-card paths back.
            rec = self._set(provider, state="skipped", at=iso(self.ledger.now()), step="setup",
                            why=f"the {name} calendar isn't set up on the Harness page")
            with self.ledger.tx() as db:
                self.ledger.set_meta(RECORD, json.dumps(rec), db)
                self.ledger.event("calendar_self_check_skipped", {"id": rec["id"], "calendar": provider}, db=db)
            log.warning("%s %s: %s skipped: it isn't set up on the Harness page, so its cards stay held", LOG,
                        rec.get("version", ""), name)
            return
        try:
            side = (_Gmail if provider == "gmail" else _Family)(self, rec["id"], nonce)
            made: list[str] = []
            try:
                self._steps(side, made, rec)
            finally:
                left = self._clear(side, made)
                for leftover in self.cc.created_by(rec["id"]):
                    if leftover.get("cal") == provider:
                        left += self._clear_created(side, leftover, rec["id"])
            if left:
                raise NoAnswer("cleanup", f"{left} test event{'s' * (left != 1)} couldn't be shown gone yet")
        except NoAnswer as e:
            self._no_answer(provider, e)
        except Failed as e:
            self._failed(provider, e)
        except (cal.Refuse, ics_edit.Cant, ical.Unreadable, ValueError, KeyError, TypeError, AttributeError) as e:
            self._failed(provider, Failed("setup", f"the check couldn't run its steps ({type(e).__name__})"))
        else:
            self._passed(provider)

    def _set_up(self, provider: str) -> bool:
        if provider == "gmail":
            google = self.cc.google
            return google is not None and bool(self.cc._gmail_address()) \
                and getattr(google, "configured", lambda: True)() is not False
        client = self.cc.client
        return client is not None and getattr(client, "configured", lambda: True)() is not False

    def _steps(self, side, made: list[str], rec: dict) -> None:
        zone = ZoneInfo(self.cc.tz)
        day = self._free_day(side, zone)
        t0 = datetime.combine(day, dtime(TEST_HOUR, 0), zone)
        self.slot = t0
        quarter = timedelta(minutes=15)

        def create(step: str, title: str, start: datetime, end: datetime, rule: str = "") -> str:
            ident = side.ident()
            self._track(side, ident)                   # kept before the write goes out
            made.append(ident)
            side.add(step, ident, cal.SMOKE_PREFIX + title, start, end, rule)
            return ident

        def shows(step: str, ident: str, start: datetime, end: datetime, title: str = "") -> str:
            """Read back by its id: there, ours, at exactly these times (and this title). Its version."""
            state, etag, got = side.read(step, ident)
            if state != "ok":
                raise Failed(step, "its test event isn't there on a read back")
            if not side.tagged(got):
                raise Failed(step, "its test event read back without the check's tag")
            if side.times(got) != (start, end):
                raise Failed(step, f"its test event reads back at {side.times(got)}, not {(start, end)}")
            if title and side.title(got) != cal.SMOKE_PREFIX + title:
                raise Failed(step, "its test event reads back with another title")
            return etag

        # 1. an add, read back
        one = create("add", "add, move and removal", t0, t0 + quarter)
        etag = shows("add", one, t0, t0 + quarter, "add, move and removal")
        # 2. a move, sent with the version just read, read back
        side.move("move", one, etag, t0 + 2 * quarter, t0 + 3 * quarter)
        etag = shows("move", one, t0 + 2 * quarter, t0 + 3 * quarter)
        # 3. its undo: back where it was, with the version just read, read back
        side.move("undo", one, etag, t0, t0 + quarter)
        etag = shows("undo", one, t0, t0 + quarter)
        # 4. a move whose event changed after its version was read: the read just before the write finds another
        #    version, so nothing is sent, and a read shows the event as the edit in between left it
        kept = etag
        side.note("stale", one, etag, t0 + 2 * quarter)
        now = shows("stale", one, t0, t0 + 2 * quarter)
        if cal._etag_same(now, kept):
            raise Failed("stale", "an edit of its test event left the event's version as it was")
        _, before_write, _ = side.read("stale", one)
        if cal._etag_same(before_write, kept):
            raise Failed("stale", "the read before the write didn't see the edit in between")
        shows("stale", one, t0, t0 + 2 * quarter)     # nothing was sent: still as the edit left it
        # 5. a removal, with the version just read, read back gone
        _, etag, _ = side.read("remove", one)
        side.remove("remove", one, etag)
        if side.read("remove", one)[0] != "gone":
            raise Failed("remove", "its test event is still there after its removal")
        # 6. a move of one day of a throwaway repeating event; the other days stay
        series = create("series_move", "repeating move", t0 + timedelta(days=1), t0 + timedelta(days=1) + quarter,
                        "FREQ=DAILY;COUNT=3")
        days = [t0 + timedelta(days=n) for n in (1, 2, 3)]
        state, etag, at = side.day_times("series_move", series, days[1])
        if state != "ok" or at != (days[1], days[1] + quarter):
            raise Failed("series_move", "the second day of its repeating test event isn't there as written")
        side.move_day("series_move", series, days[1], etag, days[1] + 2 * quarter, days[1] + 3 * quarter)
        for n, first in enumerate(days):
            want = (first + 2 * quarter, first + 3 * quarter) if n == 1 else (first, first + quarter)
            state, _, at = side.day_times("series_move", series, first)
            if state != "ok" or at != want:
                raise Failed("series_move", f"day {n + 1} of its repeating test event reads back at {at}, not {want}")
        # 7. two days of one series taken off, one write each, each with the version just read
        series2 = create("series_days", "repeating removal", t0 + timedelta(days=1, minutes=60),
                         t0 + timedelta(days=1, minutes=75), "FREQ=DAILY;COUNT=3")
        days2 = [t0 + timedelta(days=n, minutes=60) for n in (1, 2, 3)]
        for first in (days2[0], days2[2]):
            state, etag, at = side.day_times("series_days", series2, first)
            if state != "ok":
                raise Failed("series_days", "a day of its repeating test event isn't there as written")
            side.remove_day("series_days", series2, first, etag)
        for n, first in enumerate(days2):
            state, _, at = side.day_times("series_days", series2, first)
            if (state == "gone") != (n in (0, 2)) or (n == 1 and at != (first, first + quarter)):
                raise Failed("series_days", f"day {n + 1} of its repeating test event reads back wrong after two "
                                            "days were taken off")
        # 8. the conformance item, quiet: kept on the gate, nothing said
        status, said, extra = self.cc.conformance({"id": rec["id"]}, side.name, quiet=True,
                                                  at=t0 + timedelta(hours=2))     # 5 AM, inside the free hours
        conf = (cal.card_gate(self.ledger).get("conformance") or {}).get(side.name) or {}
        if status != "ok":
            if conf.get("result") in ("ignored", "partial") or conf.get("fresh_failed"):
                raise Failed("conformance", render.plain(said).split(": ", 1)[-1])
            raise NoAnswer("conformance", conf.get("why") or cal._answer_words(conf.get("answers") or {}))
        if not conf.get("cleared", True):
            raise NoAnswer("cleanup", "the conformance item's test events couldn't all be taken off yet")

    def _free_day(self, side, zone: ZoneInfo) -> date:
        """The first day, FIRST_DAY on and a week later each try, where 2 to 6 AM is free on it and the 3 days
        after (the test events' own days), so they're far from any real event."""
        today = self.ledger.now().astimezone(zone).date()
        for n in range(SLOT_TRIES):
            day = today + timedelta(days=FIRST_DAY + 7 * n)
            if all(side.free("slot", datetime.combine(day + timedelta(days=k), dtime(TEST_HOUR - 1), zone),
                             datetime.combine(day + timedelta(days=k), dtime(TEST_HOUR + 3), zone))
                   for k in range(4)):
                return day
        raise Failed("slot", f"no free early morning in the {SLOT_TRIES} weeks it looked at")

    # -- its test events ---------------------------------------------------------------------------------------------
    def _left(self) -> list[dict]:
        try:
            got = json.loads(self.ledger.get_meta(LEFT) or "[]")
        except ValueError:
            return []
        return [x for x in got if isinstance(x, dict)]

    def _track(self, side, ident: str) -> None:
        left = self._left()
        left.append({"cal": side.name, "ident": ident, "tag": side.tag, "nonce": side.nonce,
                     "at": iso(self.ledger.now())})
        with self.ledger.tx() as db:
            self.ledger.set_meta(LEFT, json.dumps(left), db)

    def _untrack(self, cal_name: str, ident: str) -> None:
        left = [x for x in self._left() if not (x.get("cal") == cal_name and x.get("ident") == ident)]
        with self.ledger.tx() as db:
            self.ledger.set_meta(LEFT, json.dumps(left), db)

    def _gone(self, side, ident: str) -> bool:
        """One test event taken off with its version, if it's still there and still ours, and read back gone.
        Whether it's shown gone (then it's no longer kept as left). Never raises: no answer is "not yet"."""
        try:
            state, etag, got = side.read("cleanup", ident)
            if state == "ok":
                if not side.tagged(got):
                    log.warning("%s: a test event on %s no longer carries the check's tag, so it's left alone",
                                LOG, cal.provider_name(side.name))
                    self._untrack(side.name, ident)
                    return True
                side.remove("cleanup", ident, etag)
                state, _, _ = side.read("cleanup", ident)
        except (NoAnswer, Failed, ValueError, KeyError, TypeError, AttributeError):
            return False
        if state == "gone":
            self._untrack(side.name, ident)
            return True
        return False

    def _clear(self, side, made: list[str]) -> int:
        """Every test event this attempt made, taken off and read back gone: how many couldn't be shown gone."""
        return sum(not self._gone(side, ident) for ident in side.clear_order(list(made)))

    def _clear_created(self, side, entry: dict, run_id: str) -> int:
        """The conformance item's own test events (kept by calendar_change._note_created under this check's id),
        taken off the same way; each shown gone comes off that list."""
        ident = entry.get("id") or entry.get("href") or ""
        if not ident:
            return 0
        nonce = entry.get("nonce", "")
        probe = (_Gmail if side.name == "gmail" else _Family)(self, run_id, nonce)
        self._track(probe, ident)
        left = int(not self._gone(probe, ident))
        if not left:
            got = [e for e in self.cc.created_by(run_id) if e != entry]
            with self.ledger.tx() as db:
                self.ledger.set_meta(cal.SMOKE_CREATED + run_id, json.dumps(got), db)
        return left

    def sweep(self, force: bool = False) -> int:
        """Test events an earlier attempt left (it was cut off, or the calendar stopped answering): each taken off
        while it still carries its check's tag and nonce, and read back gone. At most every SWEEP_EVERY. How many
        are still left."""
        left = self._left()
        if not left:
            return 0
        rec = record(self.ledger)
        try:
            last = datetime.fromisoformat(rec.get("swept") or "")
        except ValueError:
            last = None
        now = self.ledger.now()
        if not force and last is not None and now - last < SWEEP_EVERY:
            return len(left)
        for x in left:
            if x.get("cal") not in cal.SMOKE_PROVIDERS:
                continue
            if (x["cal"] == "gmail" and self.cc.google is None) or (x["cal"] == "family" and self.cc.client is None):
                continue
            try:
                side = (_Gmail if x["cal"] == "gmail" else _Family)(self, x.get("tag", ""), x.get("nonce", ""))
            except Exception:                     # noqa: BLE001: kept, and tried again at the next sweep
                continue
            self._gone(side, x.get("ident", ""))
        if rec.get("id"):
            rec = record(self.ledger)
            rec["swept"] = iso(now)
            with self.ledger.tx() as db:
                self.ledger.set_meta(RECORD, json.dumps(rec), db)
        return len(self._left())

    # -- outcomes ----------------------------------------------------------------------------------------------------
    def _set(self, provider: str, **fields) -> dict:
        rec = record(self.ledger)
        st = rec.setdefault("calendars", {}).setdefault(provider, {})
        st.update(fields)
        return rec

    def _passed(self, provider: str) -> None:
        now = iso(self.ledger.now())
        rec = self._set(provider, state="passed", at=now, step="", why="")
        gate = cal.card_gate(self.ledger)
        with self.ledger.tx() as db:
            self.ledger.set_meta(RECORD, json.dumps(rec), db)
            if gate:
                gate.setdefault("seen", {}).setdefault(provider, {}).update(fenced=now, series=now)
                gate.setdefault("verified", {})[provider] = now
                (gate.get("blocked") or {}).pop(provider, None)
                gate["self_check"] = rec["id"]
                self.ledger.set_meta(cal.CARD_GATE, json.dumps(gate), db)
            self.ledger.event("calendar_self_check_passed", {"id": rec["id"], "calendar": provider}, db=db)
        log.info("%s %s: %s passed: an add, a move and its undo, a move of an event changed in between (nothing "
                 "sent), a removal, a move of one day of a repeating event, two days of one taken off, and the "
                 "conformance item, each read back, and every test event taken off and read back gone; %s cards "
                 "are open", LOG, rec.get("version", ""), cal.provider_name(provider), cal.provider_name(provider))

    def _failed(self, provider: str, e: Failed) -> None:
        rec = self._set(provider, state="failed", at=iso(self.ledger.now()), step=e.step, why=e.why[:300])
        name = cal.provider_name(provider)
        held = self._held_count(provider)
        text = (f"Harness's check after installing {rec.get('version', '')} failed on {name}, at the "
                f"{STEP_WORDS.get(e.step, e.step)} step: {e.why}. {name} changes stay held"
                + (f" ({held} of Dane's requests waiting)" if held else "")
                + ", and the check's own test events were taken off (any it couldn't show gone are tried again by "
                  "itself). Nothing went to Dane. It needs a fix through a Build; tell him only if one of his own "
                  "requests can't be done, in one plain line.")
        with self.ledger.tx() as db:
            self.ledger.set_meta(RECORD, json.dumps(rec), db)
            self._queue(db, f"failed:{rec['id']}:{provider}", text)
            self.ledger.event("calendar_self_check_failed", {"id": rec["id"], "calendar": provider, "step": e.step,
                                                             "why": e.why[:300]}, db=db)
        log.warning("%s %s: %s failed at the %s step: %s; %s cards stay held and Cain was told", LOG,
                    rec.get("version", ""), name, e.step, e.why, name)

    def _no_answer(self, provider: str, e: NoAnswer) -> None:
        rec = record(self.ledger)
        st = (rec.get("calendars") or {}).get(provider) or {}
        tries = int(st.get("tries") or 0) + 1
        wait = RETRY_S[min(tries - 1, len(RETRY_S) - 1)]
        now = self.ledger.now()
        since = st.get("since") or iso(now)
        rec = self._set(provider, state="waiting", tries=tries, next=iso(now + timedelta(seconds=wait)),
                        since=since, step=e.step, why=e.why[:300])
        name = cal.provider_name(provider)
        with self.ledger.tx() as db:
            try:
                long = now - datetime.fromisoformat(since) >= SILENT_FOR
            except ValueError:
                long = False
            if long and not st.get("told_silent"):
                rec["calendars"][provider]["told_silent"] = iso(now)
                self._queue(db, f"silent:{rec['id']}:{provider}",
                            f"Harness's check after installing {rec.get('version', '')} has had no answer from {name} "
                            f"for {int(SILENT_FOR.total_seconds() // 3600)} hours (last at the "
                            f"{STEP_WORDS.get(e.step, e.step)} step: {e.why}). It keeps trying by itself, and {name} "
                            "changes stay held until it passes. Nothing went to Dane.")
            self.ledger.set_meta(RECORD, json.dumps(rec), db)
            self.ledger.event("calendar_self_check_no_answer", {"id": rec["id"], "calendar": provider,
                                                                "step": e.step, "tries": tries}, db=db)
        log.warning("%s %s: %s didn't answer at the %s step (%s); trying again in %d minutes, not a pass", LOG,
                    rec.get("version", ""), name, e.step, e.why, max(1, wait // 60))

    def _held_count(self, provider: str) -> int:
        n = 0
        for _, held, _ in self.cc._held_rows():
            n += provider in (held.get("providers") or [])
        return n

    # -- his requests while the check holds their calendar ------------------------------------------------------------
    def hold_quietly(self, pid: str, job_id: str, providers: list[str], db) -> None:
        """A request of his held while the check holds its calendar (runner): no card about the check. It comes back
        on a fresh card once the check passes there. Where the check failed, Cain gets one line so he can tell him
        in one plain line that it can't be done for now."""
        self.ledger.set_meta(f"{QUIET}{job_id}", json.dumps({"providers": providers, "proposal": pid,
                                                             "at": iso(self.ledger.now())}), db)
        rec = record(self.ledger)
        failed = [p for p in providers if ((rec.get("calendars") or {}).get(p) or {}).get("state") == "failed"]
        if failed:
            names = " and ".join(cal.provider_name(p) for p in failed)
            self._queue(db, f"held:{job_id}",
                        f"One of Dane's calendar requests (for {names}) can't be done for now: Harness's check after "
                        f"installing failed on {names}, so it's held. Tell him so in one plain line. It comes back to "
                        "him on a fresh card once a fixed build passes the check there.")
        self.ledger.event("calendar_change_held_quietly", {"proposal": pid, "calendars": providers}, db=db)

    # -- lines for Cain ------------------------------------------------------------------------------------------------
    def _queue(self, db, key: str, text: str) -> None:
        try:
            got = json.loads(self.ledger.get_meta(RELAY) or "[]")
        except ValueError:
            got = []
        if any(x.get("key") == key for x in got if isinstance(x, dict)):
            return
        got.append({"key": key, "text": text, "at": iso(self.ledger.now())})
        self.ledger.set_meta(RELAY, json.dumps(got), db)

    def flush(self) -> int:
        """Each waiting line goes to Cain through his link, oldest first; one it doesn't take waits for the next
        tick. How many are still waiting."""
        try:
            got = [x for x in json.loads(self.ledger.get_meta(RELAY) or "[]") if isinstance(x, dict)]
        except ValueError:
            got = []
        if not got or self.relay is None:
            return len(got)
        sent = 0
        for x in got:
            try:
                self.relay(str(x.get("text") or ""))
            except Exception as e:                # noqa: BLE001: tried again at the next tick
                log.warning("%s: a line for Cain couldn't go yet: %s", LOG, type(e).__name__)
                break
            sent += 1
        if sent:
            with self.ledger.tx() as db:
                self.ledger.set_meta(RELAY, json.dumps(got[sent:]), db)
        return len(got) - sent


def quiet_hold(ledger: Ledger, job_ids: list[str]) -> dict:
    """What a quiet hold recorded for any of these jobs (controller._finish_handovers), {} when none."""
    for j in job_ids:
        got = cal._meta_json(ledger, f"{QUIET}{j}")
        if got:
            return got
    return {}

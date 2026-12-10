"""The one sync's live self-test (ONESYNC.md, Proof suite): run once per build, in shadow mode, on his
real calendars, with events titled "Sync test". It proves the readers see a change, the planner and the
writer follow it, a hand deletion is kept, and it cleans up after itself. Activation waits on it.

Each step makes one change, then waits for the engine's own cycles (every 20 seconds while this runs)
to show the result through the same reads and writes the live sync uses. The old copiers stand aside
while it runs (SyncEngine.holds_old), so only the new sync answers the test events.

Steps:
 1. a Personal "Sync test PT" tomorrow evening: its Family copy appears
 2. it moves an hour later: the copy moves
 3. a repeating test, three days: three copies; one day cancelled: only that copy goes
 4. both tests deleted: their copies go
 5. a Family test in work hours: a kids block on Personal
 6. that block deleted by hand: kept off (an exception), not made again
 7. the Family test deleted: cleaned up
Copies need his first name in the settings; without it steps 1 to 4 are skipped (copies are off)."""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import replace
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from .ledger import iso
from .sync_model import COPY, FAMILY, KIDS, PERSONAL, Src

log = logging.getLogger("harness.sync.proof")

TITLE = "Sync test"
PREFIX = "hq"                       # its events' Google ids and Family uids ("hq-"): base32hex-safe
STEP_TIMEOUT = timedelta(minutes=10)
RETRY_AFTER = timedelta(hours=6)    # a failed self-test runs again this long after, on the same build
STATE = "sync_proof_state"          # {"build", "step", "at", "ids": {...}, "times": {...}}


def _id(build: str, what: str) -> str:
    return PREFIX + hashlib.sha256(f"{build}:{what}".encode()).hexdigest()[:30]


class Proof:
    def __init__(self, engine, *, build_fn):
        self.engine = engine
        self.ledger = engine.ledger
        self.store = engine.store
        self.build_fn = build_fn

    # -- what the engine asks ---------------------------------------------------------------------
    def _state(self) -> dict:
        try:
            got = json.loads(self.ledger.get_meta(STATE) or "{}")
        except ValueError:
            return {}
        return got if isinstance(got, dict) and got.get("build") == self.build_fn() else {}

    def _save(self, state: dict) -> None:
        with self.ledger.tx() as db:
            self.ledger.set_meta(STATE, json.dumps(state, sort_keys=True), db)

    def running(self) -> bool:
        s = self._state()
        return bool(s) and s.get("step", 0) > 0 and not s.get("done")

    def is_test(self, src: Src) -> bool:
        return src.title.startswith(TITLE) and (src.ext_id.rsplit("/", 1)[-1].startswith(PREFIX)
                                                or src.uid.startswith(PREFIX))

    def for_plan(self, src: Src) -> Src:
        """A Personal test event as the planner takes it: without "Sync test", since family_copy never
        copies a title with "sync" in it (a meeting word), so "Sync test PT" is planned as a PT."""
        if src.cal == PERSONAL and self.is_test(src):
            return replace(src, title=src.title[len(TITLE):].strip() or src.title)
        return src

    def is_test_key(self, source_key: str, sources: dict) -> bool:
        src = sources.get(source_key)
        if src is not None:
            return self.is_test(src)
        return f"|{PREFIX}" in source_key   # a test source already gone: its blocks may come off

    # -- running it ---------------------------------------------------------------------------------
    def due(self, now: datetime) -> bool:
        p = self.store.proof() or {}
        if p.get("build") == self.build_fn():
            if p.get("passed"):
                return False
            if p.get("failed") and now - datetime.fromisoformat(p["at"]) < RETRY_AFTER:
                return False
        return not self.running()

    def step(self, now: datetime) -> None:
        if self.store.mode() != "shadow":
            return
        s = self._state()
        if not s or s.get("done"):
            if self.due(now):
                s = {"build": self.build_fn(), "step": 0, "at": iso(now), "ids": {}, "times": {}}
            else:
                return
        try:
            self._advance(s, now)
        except Exception as e:  # a self-test that breaks fails; it never takes the App down
            log.exception("sync self-test")
            self._finish(s, now, False, f"it stopped on an error ({type(e).__name__})")

    def _tomorrow(self, now: datetime, at: time) -> datetime:
        zone = ZoneInfo(self.engine.tz)
        d = now.astimezone(zone).date() + timedelta(days=1)
        return datetime.combine(d, at, zone)

    def _work_slot(self, now: datetime) -> datetime:
        cfg = self.engine._cfg()
        zone = ZoneInfo(self.engine.tz)
        d = now.astimezone(zone).date() + timedelta(days=1)
        while d.weekday() not in cfg.work_days:
            d += timedelta(days=1)
        start = datetime.combine(d, cfg.work_start, zone) + timedelta(hours=1)
        return start

    def _go(self, s: dict, now: datetime, step: int) -> None:
        s["step"], s["at"] = step, iso(now)
        self._save(s)

    def _late(self, s: dict, now: datetime) -> bool:
        return now - datetime.fromisoformat(s["at"]) > STEP_TIMEOUT

    def _took(self, s: dict, now: datetime, name: str) -> None:
        s["times"][name] = round((now - datetime.fromisoformat(s["at"])).total_seconds())

    def _advance(self, s: dict, now: datetime) -> None:
        e = self.engine
        address = e.address_fn()
        name = (e.name_fn() or "").strip()
        step = s.get("step", 0)
        b = s["build"]
        ids = s["ids"]
        if step == 0:
            if not name:
                return self._go_family(s, now)
            ids["one"] = _id(b, "one")
            start = self._tomorrow(now, time(20, 0))
            if not self._insert(address, ids["one"], f"{TITLE} PT", start, start + timedelta(minutes=30)):
                return self._finish(s, now, False, "it couldn't add its test event to your Gmail calendar")
            return self._go(s, now, 1)
        if step == 1:
            if self._copy_at(ids["one"], self._tomorrow(now, time(20, 0))):
                self._took(s, now, "copy appears")
                start = self._tomorrow(now, time(21, 0))
                if not self._move(address, ids["one"], start, start + timedelta(minutes=30)):
                    return self._finish(s, now, False, "it couldn't move its test event")
                return self._go(s, now, 2)
            return self._timeout(s, now, "a new Gmail event didn't get its Family copy")
        if step == 2:
            if self._copy_at(ids["one"], self._tomorrow(now, time(21, 0))):
                self._took(s, now, "copy moves")
                ids["series"] = _id(b, "series")
                start = self._tomorrow(now, time(19, 0))
                if not self._insert(address, ids["series"], f"{TITLE} PT", start, start + timedelta(minutes=30),
                                    rrule="RRULE:FREQ=DAILY;COUNT=3"):
                    return self._finish(s, now, False, "it couldn't add its repeating test event")
                return self._go(s, now, 3)
            return self._timeout(s, now, "a moved Gmail event's Family copy didn't move")
        if step == 3:
            if len(self._copies_of(ids["series"])) == 3:
                self._took(s, now, "series copied")
                second = self._tomorrow(now, time(19, 0)) + timedelta(days=1)
                inst = f"{ids['series']}_{second.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}"
                if e.google.change(address, inst, {"status": "cancelled"}, None).kind != "ok":
                    return self._finish(s, now, False, "it couldn't cancel one day of its repeating test")
                return self._go(s, now, 4)
            return self._timeout(s, now, "a repeating Gmail event didn't get a copy for each day")
        if step == 4:
            if len(self._copies_of(ids["series"])) == 2:
                self._took(s, now, "one day cancelled")
                for gid in (ids["one"], ids["series"]):
                    e.google.drop(address, gid, None)
                return self._go(s, now, 5)
            return self._timeout(s, now, "cancelling one day of a series didn't take only that day's copy off")
        if step == 5:
            if not self._copies_of(ids["one"]) and not self._copies_of(ids["series"]):
                self._took(s, now, "copies removed")
                return self._go_family(s, now)
            return self._timeout(s, now, "deleting a Gmail event didn't take its Family copy off")
        if step == 6:
            row = self._block_for(ids["family"])
            if row is not None and row.ext_id in e._views()[PERSONAL]:
                self._took(s, now, "kids block appears")
                ids["block"] = row.ext_id
                if e.google.drop(address, row.ext_id, None).kind not in ("ok", "gone"):
                    return self._finish(s, now, False, "it couldn't delete its test block")
                return self._go(s, now, 7)
            return self._timeout(s, now, "a Family event in work hours didn't get its block on Gmail")
        if step == 7:
            kept = any(r[0] == KIDS and s["ids"]["family"] in r[2] for r in self.store.exceptions())
            row = self._block_for(ids["family"])
            if kept and (row is None or not row.live):
                self._took(s, now, "hand delete kept")
                s["confirm_after"] = iso(now + timedelta(minutes=1))
                return self._go(s, now, 8)
            return self._timeout(s, now, "a block deleted by hand wasn't kept off")
        if step == 8:
            if now < datetime.fromisoformat(s["confirm_after"]):
                return
            row = self._block_for(ids["family"])
            if row is not None and row.live:
                return self._finish(s, now, False, "a block deleted by hand came back")
            href = self._family_href(ids["family"])
            got, _ = e.client.fetch(href)       # (outcome, text): the version is the outcome's
            e.client.remove_at(href, (got.etag or None) if got.kind == "ok" else None)
            return self._go(s, now, 9)
        if step == 9:
            if not self._family_present(ids["family"]):
                self._took(s, now, "cleaned up")
                with self.ledger.tx() as db:
                    db.execute("DELETE FROM sync_exception WHERE source LIKE ?", (f"%|{PREFIX}%",))
                return self._finish(s, now, True, "")
            return self._timeout(s, now, "its Family test event didn't go")

    def _go_family(self, s: dict, now: datetime) -> None:
        e = self.engine
        s["ids"]["family"] = f"{PREFIX}-" + _id(s["build"], "family")[len(PREFIX):]
        start = self._work_slot(now)
        href = self._family_href(s["ids"]["family"])
        got = e.client.put_new(href, _ics(s["ids"]["family"], f"{TITLE} pickup", start, start + timedelta(minutes=30), now))
        if got.kind not in ("ok", "exists"):
            return self._finish(s, now, False, "it couldn't add its test event to the Family calendar")
        self._go(s, now, 6)

    def _timeout(self, s: dict, now: datetime, why: str) -> None:
        if self._late(s, now):
            self._finish(s, now, False, why)

    def _finish(self, s: dict, now: datetime, passed: bool, why: str) -> None:
        if not passed:
            self._clean(s)
        s["done"] = True
        self._save(s)
        result = {"build": s["build"], "at": iso(now), "passed": passed, "failed": not passed, "why": why,
                  "times": s.get("times", {})}
        self.store.set_proof(result)
        self.ledger.event("sync_proof", result)
        log.info("sync self-test %s%s", "passed" if passed else "failed: ", why)

    def _clean(self, s: dict) -> None:
        """Every test event it made, gone: the next cycles take their blocks off."""
        e = self.engine
        address = e.address_fn()
        for k in ("one", "series"):
            if s["ids"].get(k):
                e.google.drop(address, s["ids"][k], None)
        if s["ids"].get("family"):
            href = self._family_href(s["ids"]["family"])
            got, _ = e.client.fetch(href)
            if got.kind == "ok":
                e.client.remove_at(href, got.etag or None)

    # -- looking --------------------------------------------------------------------------------------
    def _insert(self, address: str, gid: str, title: str, start: datetime, end: datetime, rrule: str = "") -> bool:
        body = {"id": gid, "summary": title, "start": {"dateTime": start.isoformat(), "timeZone": self.engine.tz},
                "end": {"dateTime": end.isoformat(), "timeZone": self.engine.tz}, "transparency": "opaque",
                "reminders": {"useDefault": False}}
        if rrule:
            body["recurrence"] = [rrule]
        got = self.engine.google.insert(address, body)
        return got.kind in ("ok", "exists")

    def _move(self, address: str, gid: str, start: datetime, end: datetime) -> bool:
        fields = {"start": {"dateTime": start.isoformat(), "timeZone": self.engine.tz},
                  "end": {"dateTime": end.isoformat(), "timeZone": self.engine.tz}}
        return self.engine.google.change(address, gid, fields, None).kind == "ok"

    def _copies_of(self, gid: str) -> list:
        """Its live Family copies that a Family read shows."""
        present = set(self.engine._views()[FAMILY])
        from .caldav import href_path
        return [r for r in self.store.owned_in(FAMILY, live_only=True).values()
                if r.role == COPY and gid in r.source and href_path(r.href or r.ext_id) in present]

    def _copy_at(self, gid: str, start: datetime) -> bool:
        return any(r.start == start or (isinstance(r.start, datetime) and r.start.astimezone(timezone.utc)
                                        == start.astimezone(timezone.utc)) for r in self._copies_of(gid))

    def _block_for(self, uid: str):
        rows = [r for r in self.store.owned_in(PERSONAL).values() if r.role == KIDS and uid in r.source]
        return rows[0] if rows else None

    def _family_href(self, uid: str) -> str:
        return self.engine.client.href_for(uid)

    def _family_present(self, uid: str) -> bool:
        return any(uid in rid for rid in self.engine._views()[FAMILY])


def _ics(uid: str, title: str, start: datetime, end: datetime, now: datetime) -> str:
    def utc(v: datetime) -> str:
        return v.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//harness//onesync-test//EN", "BEGIN:VEVENT",
             f"UID:{uid}", f"DTSTAMP:{utc(now)}", f"DTSTART:{utc(start)}", f"DTEND:{utc(end)}",
             f"SUMMARY:{title}", "END:VEVENT", "END:VCALENDAR"]
    return "\r\n".join(lines) + "\r\n"

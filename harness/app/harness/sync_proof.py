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
Copies need his first name in the settings; without it steps 1 to 4 are skipped (copies are off).

0.28.1: each attempt has ids of its own (a retry never reuses an id Google keeps for a deleted event)
and fixes "tomorrow" and the work slot once, when it starts (a run across midnight doesn't shift them).
Its checks look at the events read back from the calendars, not at the sync's own records, and a copy
that can't be read counts as still there. Every test event it asks to delete is kept on a list, across
builds, until an exact read by its id shows it gone, with a health item open while any remain. The
exception its hand delete made goes only with its Family test event's entry on that list, matched by
that event's exact id.

0.28.2: each run has a run id of its own, and every test event it makes carries it (Google: a private extended
property; Family: a line of its own beside the test uid). An id is noted before its create, and nothing is ever
deleted on that note alone: on an "already exists" answer, and before deleting any test event (by a run, from the
made list or from the cleanup list), that exact event is read and taken off only if it carries this run's id. One
that doesn't is left where it is, dropped from the lists, and the collision is logged once. An entry from before
the run id (on either list, in its old shape) is legacy: never deleted, never dropped, kept on the cleanup list
with its health item open until an exact read of its id shows it gone, then retired."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import secrets
from dataclasses import replace
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from . import caldav, ical
from .ledger import iso
from .sync_model import COPY, FAMILY, KIDS, PERSONAL, Issue, Src
from .sync_write import caldav_block

log = logging.getLogger("harness.sync.proof")

TITLE = "Sync test"
PREFIX = "hq"                       # its events' Google ids and Family uids ("hq-"): base32hex-safe
STEP_TIMEOUT = timedelta(minutes=10)
RETRY_AFTER = timedelta(hours=6)    # a failed self-test runs again this long after, on the same build
STATE = "sync_proof_state"          # {"build", "attempt", "day", "work", "step", "at", "ids": {...}, "times": {...}}
ATTEMPTS = "sync_proof_attempts"    # how many runs were ever started: each one's ids are its own
CLEANUP = "sync_proof_cleanup"      # {id: {"cal", "asked"}}: test events asked gone, not yet read gone
MADE = "sync_proof_made"            # {id: {"cal", "run"}}: test events about to be or already made, written before the create
RUN_PROP = "harness_proof_run"      # Google: the private extended property naming the run that made a test event
RUN_LINE = "X-HARNESS-PROOF-RUN"    # Family: the line naming it
CLEANUP_HEALTH = "proof|cleanup"
CLEANUP_DUE = timedelta(hours=1)


def _id(build: str, what: str, attempt: int = 0) -> str:
    return PREFIX + hashlib.sha256(f"{build}:{attempt}:{what}".encode()).hexdigest()[:30]


def _json(text: str) -> dict:
    try:
        got = json.loads(text or "{}")
    except ValueError:
        return {}
    return got if isinstance(got, dict) else {}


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
        self._settle_made(now)
        self.sweep(now)
        if self.store.mode() != "shadow":
            return
        s = self._state()
        if not s or s.get("done"):
            if not self.due(now) or self.engine.last_plan is None:
                return                  # no plan yet: the days he is away aren't known, so no slot is chosen
            s = self._begin(now)
        try:
            self._advance(s, now)
        except Exception as e:  # a self-test that breaks fails; it never takes the App down
            log.exception("sync self-test")
            self._finish(s, now, False, f"it stopped on an error ({type(e).__name__})")

    def _begin(self, now: datetime) -> dict:
        """A new run: the next attempt number (so its ids are its own), and its fixture times fixed now."""
        try:
            attempt = int(self.ledger.get_meta(ATTEMPTS) or 0) + 1
        except ValueError:
            attempt = 1
        zone = ZoneInfo(self.engine.tz)
        day = now.astimezone(zone).date() + timedelta(days=1)
        cfg = self.engine._cfg()
        work = day
        away = self.engine.last_plan.trip_days        # the plan's own: no kids block on those days
        while work.weekday() not in cfg.work_days or work in away:
            work += timedelta(days=1)
        slot = datetime.combine(work, cfg.work_start, zone) + timedelta(hours=1)
        with self.ledger.tx() as db:
            self.ledger.set_meta(ATTEMPTS, str(attempt), db)
        return {"build": self.build_fn(), "attempt": attempt, "run": secrets.token_hex(8), "day": day.isoformat(),
                "work": iso(slot), "step": 0, "at": iso(now), "ids": {}, "times": {}}

    def _tomorrow(self, s: dict, at: time) -> datetime:
        """At this time on the run's own "tomorrow", fixed when it started."""
        return datetime.combine(date.fromisoformat(s["day"]), at, ZoneInfo(self.engine.tz))

    def _work_slot(self, s: dict) -> datetime:
        return datetime.fromisoformat(s["work"])

    def _ids_for(self, s: dict, what: str) -> str:
        return _id(s["build"], what, int(s.get("attempt") or 0))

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
        ids = s["ids"]
        if step == 0:
            if not name:
                return self._go_family(s, now)
            self._will_make(s, "one", PERSONAL, self._ids_for(s, "one"))
            start = self._tomorrow(s, time(20, 0))
            if not self._insert(s, "one", address, f"{TITLE} PT", start, start + timedelta(minutes=30)):
                return self._finish(s, now, False, "it couldn't add its test event to your Gmail calendar")
            return self._go(s, now, 1)
        if step == 1:
            if self._copy_at(ids["one"], self._tomorrow(s, time(20, 0))):
                self._took(s, now, "copy appears")
                start = self._tomorrow(s, time(21, 0))
                if not self._move(address, ids["one"], start, start + timedelta(minutes=30)):
                    return self._finish(s, now, False, "it couldn't move its test event")
                return self._go(s, now, 2)
            return self._timeout(s, now, "a new Gmail event didn't get its Family copy")
        if step == 2:
            if self._copy_at(ids["one"], self._tomorrow(s, time(21, 0))):
                self._took(s, now, "copy moves")
                self._will_make(s, "series", PERSONAL, self._ids_for(s, "series"))
                start = self._tomorrow(s, time(19, 0))
                if not self._insert(s, "series", address, f"{TITLE} PT", start, start + timedelta(minutes=30),
                                    rrule="RRULE:FREQ=DAILY;COUNT=3"):
                    return self._finish(s, now, False, "it couldn't add its repeating test event")
                return self._go(s, now, 3)
            return self._timeout(s, now, "a moved Gmail event's Family copy didn't move")
        if step == 3:
            if len(self._copies_of(ids["series"])) == 3:
                self._took(s, now, "series copied")
                second = self._tomorrow(s, time(19, 0)) + timedelta(days=1)
                inst = f"{ids['series']}_{second.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}"
                if e.google.change(address, inst, {"status": "cancelled"}, None).kind != "ok":
                    return self._finish(s, now, False, "it couldn't cancel one day of its repeating test")
                return self._go(s, now, 4)
            return self._timeout(s, now, "a repeating Gmail event didn't get a copy for each day")
        if step == 4:
            if len(self._copies_of(ids["series"])) == 2:
                self._took(s, now, "one day cancelled")
                for gid in (ids["one"], ids["series"]):
                    self._owe(PERSONAL, gid, now, _run(s))
                    self._take_off(PERSONAL, gid, _run(s))
                return self._go(s, now, 5)
            return self._timeout(s, now, "cancelling one day of a series didn't take only that day's copy off")
        if step == 5:
            read_at = e._read_at.get(FAMILY)
            fresh = read_at is not None and read_at > datetime.fromisoformat(s["at"])
            if fresh and self._all_gone(ids["one"]) and self._all_gone(ids["series"]):
                self._took(s, now, "copies removed")
                return self._go_family(s, now)
            return self._timeout(s, now, "deleting a Gmail event didn't take its Family copy off")
        if step == 6:
            found = self._block_read(ids["family"])
            if found is not None:
                self._took(s, now, "kids block appears")
                ids["block"] = found
                if e.google.drop(address, found, None).kind not in ("ok", "gone"):
                    return self._finish(s, now, False, "it couldn't delete its test block")
                return self._go(s, now, 7)
            return self._timeout(s, now, "a Family event in work hours didn't get its block on Gmail")
        if step == 7:
            kept = any(r[0] == KIDS and _uid_of(r[2]) == ids["family"] for r in self.store.exceptions())
            row = self._block_for(ids["family"])
            if kept and self._block_read(ids["family"]) is None and (row is None or not row.live):
                self._took(s, now, "hand delete kept")
                s["confirm_after"] = iso(now + timedelta(minutes=1))
                return self._go(s, now, 8)
            return self._timeout(s, now, "a block deleted by hand wasn't kept off")
        if step == 8:
            if now < datetime.fromisoformat(s["confirm_after"]):
                return
            row = self._block_for(ids["family"])
            if self._block_read(ids["family"]) is not None or (row is not None and row.live):
                return self._finish(s, now, False, "a block deleted by hand came back")
            self._owe(FAMILY, ids["family"], now, _run(s))
            self._take_off(FAMILY, ids["family"], _run(s))
            return self._go(s, now, 9)
        if step == 9:
            uid = ids["family"]
            if not self._family_present(uid) and self._whose(FAMILY, uid, _run(s))[0] == "gone":
                self._took(s, now, "cleaned up")
                owed = self.owed()
                owed.pop(uid, None)
                self._keep_owed(owed, family_gone={uid})
                return self._finish(s, now, True, "")
            return self._timeout(s, now, "its Family test event didn't go")

    def _go_family(self, s: dict, now: datetime) -> None:
        e = self.engine
        self._will_make(s, "family", FAMILY, f"{PREFIX}-" + self._ids_for(s, "family")[len(PREFIX):])
        start = self._work_slot(s)
        href = self._family_href(s["ids"]["family"])
        got = e.client.put_new(href, _ics(s["ids"]["family"], f"{TITLE} pickup", start, start + timedelta(minutes=30),
                                          now, _run(s)))
        kind = "exists" if got.kind == "changed" else got.kind     # If-None-Match refused: something is there
        if not self._claim(s, "family", FAMILY, kind):
            return self._finish(s, now, False, "it couldn't add its test event to the Family calendar")
        self._go(s, now, 6)

    def _timeout(self, s: dict, now: datetime, why: str) -> None:
        if self._late(s, now):
            self._finish(s, now, False, why)

    def _finish(self, s: dict, now: datetime, passed: bool, why: str) -> None:
        if not passed:
            self._clean(s, now)
        s["done"] = True
        self._save(s)
        self._forget_made(s)        # this run settled its own: asked gone above (_clean) or proven gone
        result = {"build": s["build"], "at": iso(now), "passed": passed, "failed": not passed, "why": why,
                  "times": s.get("times", {})}
        self.store.set_proof(result)
        self.ledger.event("sync_proof", result)
        log.info("sync self-test %s%s", "passed" if passed else "failed: ", why)

    def _clean(self, s: dict, now: datetime) -> None:
        """Every test event it made, asked gone: the next cycles take their blocks off. Each is kept on the
        cleanup list until an exact read shows it gone (sweep)."""
        for k, cal in (("one", PERSONAL), ("series", PERSONAL), ("family", FAMILY)):
            if s["ids"].get(k):
                self._owe(cal, s["ids"][k], now, _run(s))
                self._take_off(cal, s["ids"][k], _run(s))
        # The exception its hand delete made stays until an exact read shows the Family test event gone
        # (sweep): dropped sooner, a removal that failed would let the planner make the block again.

    def _take_off(self, cal: str, eid: str, run: str) -> str:
        """A test event deleted only if an exact read shows it carries this run's id; one that doesn't is left,
        dropped from the lists, and logged. The read's answer: "gone", "mine", "foreign" or "unknown"."""
        if not run:
            return "legacy"                 # from before the run id: never deleted or dropped (sweep retires it)
        answer, etag = self._whose(cal, eid, run)
        if answer == "mine":
            self._delete(cal, eid, etag)
        elif answer == "foreign":
            self._disown(cal, eid)
        return answer

    def _delete(self, cal: str, eid: str, etag: str) -> None:
        """Only after _whose said "mine" (Family: guarded by the version that read saw)."""
        if cal == PERSONAL:
            self.engine.google.drop(self.engine.address_fn(), eid, None)
        else:
            self.engine.client.remove_at(self._family_href(eid), etag or None)

    def _whose(self, cal: str, eid: str, run: str) -> tuple[str, str]:
        """One test event read by its exact id: ("gone", ""), ("mine", version) when it carries this run's id,
        ("foreign", "") when it is there without it, or ("unknown", "") (no clear answer). Google: gone when
        deleted (cancelled, 410) or never there (404). Family: gone on a 404."""
        e = self.engine
        if cal == PERSONAL:
            how, ev = e.google.look(e.address_fn(), eid)
            if how == "gone" or (how == "ok" and ev.get("status") == "cancelled"):
                return "gone", ""
            if how != "ok":
                return "unknown", ""
            private = (ev.get("extendedProperties") or {}).get("private") or {}
            mark = private.get(RUN_PROP) if isinstance(private, dict) else None
            return ("mine", "") if run and mark == run else ("foreign", "")
        got, text = e.client.fetch(self._family_href(eid))
        if got.kind == "gone":
            return "gone", ""
        if got.kind != "ok":
            return "unknown", ""
        return ("mine", got.etag or "") if run and _run_line(text) == run else ("foreign", "")

    def _claim(self, s: dict, what: str, cal: str, kind: str) -> bool:
        """Whether the create of this run's `what` stands: made now, or already there carrying this run's id (a
        restart between the create and the step). One there without it isn't this run's: disowned, and False."""
        if kind == "ok":
            return True
        if kind != "exists":
            return False
        eid = s["ids"][what]
        answer, _ = self._whose(cal, eid, _run(s))
        if answer == "mine":
            return True
        if answer != "unknown":
            s["ids"].pop(what, None)
            self._disown(cal, eid, s)
        return False

    def _disown(self, cal: str, eid: str, s: dict | None = None) -> None:
        """An event at a test id that isn't this run's: off the made and cleanup lists (and out of the run's
        state, when given), in one transaction, and logged once (it is on no list after)."""
        made = {k: v for k, v in self._made().items() if k != eid}
        owed = {k: v for k, v in self.owed().items() if k != eid}
        with self.ledger.tx() as db:
            if s is not None:
                self.ledger.set_meta(STATE, json.dumps(s, sort_keys=True), db)
            self.ledger.set_meta(MADE, json.dumps(made, sort_keys=True), db)
            self.ledger.set_meta(CLEANUP, json.dumps(owed, sort_keys=True), db)
        log.warning("sync self-test: an event at test id %s on %s isn't this run's own; left as it is", eid, cal)

    def _drop_exceptions(self, s: dict) -> None:
        """The exceptions this run's hand delete made: its own test events', by exact id."""
        mine = {v for k, v in (s.get("ids") or {}).items() if k in ("one", "series", "family") and v}
        if mine:
            with self.ledger.tx() as db:
                _drop_exceptions_for(db, mine)

    # -- cleanup that outlives a run ------------------------------------------------------------------
    def _will_make(self, s: dict, what: str, cal: str, eid: str) -> None:
        """Before a test event is made: its id, in the run's state and on the made list, in one transaction.
        A crash after the create then never leaves it unknown: the run picks up with the same id (the
        create answers "exists"), or, if that run is gone, _settle_made puts it on the cleanup list."""
        s["ids"][what] = eid
        made = self._made()
        made[eid] = {"cal": cal, "run": _run(s)}
        with self.ledger.tx() as db:
            self.ledger.set_meta(STATE, json.dumps(s, sort_keys=True), db)
            self.ledger.set_meta(MADE, json.dumps(made, sort_keys=True), db)

    def _made(self) -> dict:
        """The made list: id -> {"cal", "run"}. An entry in the old shape (id -> calendar) has no run: legacy."""
        made = {}
        for k, v in _json(self.ledger.get_meta(MADE)).items():
            if v in (PERSONAL, FAMILY):
                made[k] = {"cal": v, "run": ""}
            elif isinstance(v, dict) and v.get("cal") in (PERSONAL, FAMILY):
                made[k] = v
        return made

    def _forget_made(self, s: dict) -> None:
        mine = set((s.get("ids") or {}).values())
        made = self._made()
        if mine & made.keys():
            with self.ledger.tx() as db:
                self.ledger.set_meta(MADE, json.dumps({k: v for k, v in made.items() if k not in mine},
                                                      sort_keys=True), db)

    def _settle_made(self, now: datetime) -> None:
        """Each made test event no running run still holds (its run finished, failed, or was left by a
        restart or a new build): onto the cleanup list, asked gone, off the made list, in one transaction.
        One already gone is retired by the sweep's next exact read; one there is deleted only if it carries
        its run's id (sweep)."""
        made = self._made()
        if not made:
            return
        s = self._state()
        held = set((s.get("ids") or {}).values()) if s and not s.get("done") else set()
        stale = {k: v for k, v in made.items() if k not in held}
        if not stale:
            return
        owed = self.owed()
        for eid, v in stale.items():
            owed.setdefault(eid, {"cal": v["cal"], "asked": iso(now), "run": str(v.get("run") or "")})
        with self.ledger.tx() as db:
            self.ledger.set_meta(CLEANUP, json.dumps(owed, sort_keys=True), db)
            self.ledger.set_meta(MADE, json.dumps({k: v for k, v in made.items() if k in held},
                                                  sort_keys=True), db)

    def owed(self) -> dict:
        """The test events asked gone that no read has shown gone yet: id -> {"cal", "asked", "run"}."""
        return {k: v for k, v in _json(self.ledger.get_meta(CLEANUP)).items()
                if isinstance(v, dict) and v.get("cal") in (PERSONAL, FAMILY) and v.get("asked")}

    def _keep_owed(self, owed: dict, family_gone: set[str] = frozenset()) -> None:
        """The cleanup list as it now is; with it, in the same transaction, the exceptions of each Family
        test event an exact read just showed gone (`family_gone`), so neither outlives the other."""
        with self.ledger.tx() as db:
            self.ledger.set_meta(CLEANUP, json.dumps(owed, sort_keys=True), db)
            if family_gone:
                _drop_exceptions_for(db, family_gone)

    def _owe(self, cal: str, eid: str, now: datetime, run: str) -> None:
        owed = self.owed()
        owed[eid] = {"cal": cal, "asked": iso(now), "run": run}
        self._keep_owed(owed)

    def _present(self, cal: str, eid: str) -> bool:
        """Whether the last read of that calendar still shows this test event (any day of it)."""
        view = self.engine._views()[cal]
        if cal == FAMILY:
            return any(eid in rid for rid in view)
        for rid, raw in view.items():
            if rid == eid or rid.startswith(eid + "_"):
                if _json(raw).get("status") != "cancelled":
                    return True
        return False

    def sweep(self, now: datetime) -> None:
        """Each test event asked gone, once a read of its calendar has been made since the ask: read by its
        exact id (Google by id, Family by href). Off the list only when that read shows it gone and the
        view no longer has it (a Family one takes its hand-delete exception with it, in the same
        transaction); asked again when it is still there; kept as it is on any other answer. Absence from
        the view alone never retires it: an event can leave the view's time range and still exist. Kept
        across builds. A health item stays open while any remain."""
        owed = self.owed()
        if not owed:
            if self.store.health(CLEANUP_HEALTH) is not None:
                self.store.clear_health(CLEANUP_HEALTH)
            return
        e = self.engine
        changed = False
        family_gone: set[str] = set()
        for eid, v in sorted(owed.items()):
            read_at = e._read_at.get(v["cal"])
            if read_at is None or read_at <= datetime.fromisoformat(v["asked"]):
                continue                    # no read since it was asked gone: nothing is known yet
            run = str(v.get("run") or "")
            answer, etag = self._whose(v["cal"], eid, run)
            if not run and answer != "gone":
                continue                    # legacy (no run id): never deleted or dropped, only retired once gone
            if answer == "gone":
                if self._present(v["cal"], eid):
                    continue                # gone, but the view still has it: the next read settles it
                del owed[eid]
                if v["cal"] == FAMILY:
                    family_gone.add(eid)
            elif answer == "mine":
                self._delete(v["cal"], eid, etag)
                owed[eid] = {**v, "asked": iso(now)}
            elif answer == "foreign":
                self._disown(v["cal"], eid)         # not its own: left, off the list (the list below follows)
                del owed[eid]
            else:
                continue                    # no clear answer: kept, asked about again later
            changed = True
        if changed:
            self._keep_owed(owed, family_gone)
        if owed:
            e._raise_once(Issue(CLEANUP_HEALTH, "cleanup", "Some of the calendar sync's test events aren't "
                                "gone yet; it keeps taking them off.", now + CLEANUP_DUE))
        else:
            self.store.clear_health(CLEANUP_HEALTH)

    # -- looking --------------------------------------------------------------------------------------
    def _insert(self, s: dict, what: str, address: str, title: str, start: datetime, end: datetime,
                rrule: str = "") -> bool:
        gid = s["ids"][what]
        body = {"id": gid, "summary": title, "start": {"dateTime": start.isoformat(), "timeZone": self.engine.tz},
                "end": {"dateTime": end.isoformat(), "timeZone": self.engine.tz}, "transparency": "opaque",
                "reminders": {"useDefault": False}, "extendedProperties": {"private": {RUN_PROP: _run(s)}}}
        if rrule:
            body["recurrence"] = [rrule]
        got = self.engine.google.insert(address, body)
        return self._claim(s, what, PERSONAL, got.kind)

    def _move(self, address: str, gid: str, start: datetime, end: datetime) -> bool:
        fields = {"start": {"dateTime": start.isoformat(), "timeZone": self.engine.tz},
                  "end": {"dateTime": end.isoformat(), "timeZone": self.engine.tz}}
        return self.engine.google.change(address, gid, fields, None).kind == "ok"

    def _copies_of(self, gid: str) -> list:
        """The Family copies of this test event as the last Family read shows them (read back, not the
        sync's records): each one of ours whose sync key names a copy of it, and isn't cancelled."""
        return self._copy_reads(gid)[0]

    def _all_gone(self, gid: str) -> bool:
        """No copy of this test event left on Family as the last read shows it: none present, and none
        that can't be read (an unreadable copy is never taken as gone)."""
        present, unreadable = self._copy_reads(gid)
        return not present and not unreadable

    def _copy_reads(self, gid: str) -> tuple[list, list]:
        """(present, unreadable) copies of this test event in the last Family read. Present: parsed, ours,
        its sync key naming a copy of it, not cancelled. Unreadable: a resource at the href of a copy the
        sync owns for it, or whose sync key line names one, that can't be parsed or placed."""
        known = {caldav.href_path(r.href or r.ext_id) for r in self.store.owned_in(FAMILY).values()
                 if r.role == COPY and gid in r.source and (r.href or r.ext_id)}
        present, unreadable = [], []
        for rid, raw in sorted(self.engine._views()[FAMILY].items()):
            named = _names_copy(raw, gid)
            try:
                _, events = ical.parse_calendar(raw)
            except (ical.Unreadable, ValueError, TypeError):
                if rid in known or named:
                    unreadable.append(rid)
                continue
            if len(events) != 1 or events[0].first(caldav.MARKER) is None:
                if rid in known or named:
                    unreadable.append(rid)
                continue
            key = events[0].first(caldav.SYNC_KEY)
            if key is None or not ical.unescape(key.value).startswith(f"{COPY}|") or gid not in key.value:
                if rid in known or named:           # a later sync key line may name it
                    unreadable.append(rid)
                continue
            try:
                block = caldav_block(raw)
            except (ical.Unreadable, ValueError, TypeError):
                block = None
            if block is None:
                unreadable.append(rid)
            elif not block.cancelled:
                present.append(block)
        return present, unreadable

    def _copy_at(self, gid: str, start: datetime) -> bool:
        def utc(v):
            return v.astimezone(timezone.utc) if isinstance(v, datetime) else v
        return any(utc(b.start) == utc(start) for b in self._copies_of(gid))

    def _block_read(self, uid: str) -> str | None:
        """The Google id of the kids block for this Family test event as the last Gmail read shows it
        (read back): one of ours, marked with a kids key naming it, not cancelled."""
        for rid, raw in sorted(self.engine._views()[PERSONAL].items()):
            ev = _json(raw)
            private = (ev.get("extendedProperties") or {}).get("private") or {}
            if not isinstance(private, dict) or private.get("harness") != "onesync":
                continue
            key = str(private.get("sync_key") or "")
            source = key.split("|", 1)[1].rsplit("|", 1)[0] if key.count("|") >= 2 else ""   # role|source|leg
            if key.startswith(f"{KIDS}|") and _uid_of(source) == uid and ev.get("status") != "cancelled":
                return rid
        return None

    def _block_for(self, uid: str):
        rows = [r for r in self.store.owned_in(PERSONAL).values() if r.role == KIDS and uid in r.source]
        return rows[0] if rows else None

    def _family_href(self, uid: str) -> str:
        return self.engine.client.href_for(uid)

    def _family_present(self, uid: str) -> bool:
        return any(uid in rid for rid in self.engine._views()[FAMILY])


_KEY_LINE = re.compile(r"^" + re.escape(caldav.SYNC_KEY) + r"(?:;[^:\r\n]*)?:(.*?)\r?$", re.M | re.I)


def _names_copy(raw: str, gid: str) -> bool:
    """Whether this resource's text has a sync key line naming a copy of this test event, read as text
    (the whole of it may not parse)."""
    text = re.sub(r"\r?\n[ \t]", "", raw or "")
    return any(m.group(1).startswith(f"{COPY}|") and gid in m.group(1) for m in _KEY_LINE.finditer(text))


def _drop_exceptions_for(db, uids: set[str]) -> None:
    """The hand-delete exceptions whose source names exactly one of these uids."""
    for r in db.execute("SELECT role, day, source FROM sync_exception").fetchall():
        if _uid_of(r["source"]) in uids:
            db.execute("DELETE FROM sync_exception WHERE role=? AND day=? AND source=?",
                       (r["role"], r["day"], r["source"]))


def _uid_of(source: str) -> str:
    """The uid in a source key ("cal|uid|inst")."""
    parts = source.split("|")
    return "|".join(parts[1:-1]) if len(parts) >= 3 else (parts[1] if len(parts) == 2 else "")


def _run(s: dict) -> str:
    return str(s.get("run") or "")


def _run_line(raw: str) -> str:
    """The run id a Family test event's text carries, or ""."""
    text = re.sub(r"\r?\n[ \t]", "", raw or "")
    m = re.search(r"^" + re.escape(RUN_LINE) + r"(?:;[^:\r\n]*)?:(.*?)\r?$", text, re.M | re.I)
    return m.group(1).strip() if m else ""


def _ics(uid: str, title: str, start: datetime, end: datetime, now: datetime, run: str) -> str:
    def utc(v: datetime) -> str:
        return v.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//harness//onesync-test//EN", "BEGIN:VEVENT",
             f"UID:{uid}", f"DTSTAMP:{utc(now)}", f"DTSTART:{utc(start)}", f"DTEND:{utc(end)}",
             f"SUMMARY:{title}", f"{RUN_LINE}:{run}", "END:VEVENT", "END:VCALENDAR"]
    return "\r\n".join(lines) + "\r\n"

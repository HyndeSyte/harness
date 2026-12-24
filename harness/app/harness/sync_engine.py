"""The one sync's cycle (ONESYNC.md, Engine): read both calendars, plan, and bring each calendar to its
plan, one cycle at a time, from the controller's tick.

Modes (sync_store.MODE):
- off: nothing runs (the sync_mode option is "off").
- shadow: the install default. Reads and plans for real and records what it would write; it writes only
  for its own test events while the live self-test runs (sync_proof.py). The old copiers keep running.
- active: the old copiers stand aside (holds_old) and this writes.
- rolled_back: it took its blocks off again and handed back to the old copiers, until a new build.

Activation is automatic and once per build: the live self-test passed on his calendars, two plans in a
row agree, and the old blocks it would take off are few. Then the old copiers' blocks that match a want
are adopted where they are (nothing rewritten), and the rest of theirs come off."""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import replace
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from . import calendar_change, caldav, family_copy, google_cal, render, sync_classes, sync_plan, sync_read
from .drive import HOME, LATER, NO_ADDRESS, FAILED, is_online
from .ledger import Ledger, iso
from .sync_model import (CALENDARS, CLS_KIDS, CLS_SCHOOL, COPY, FAMILY, PERSONAL, RUN_OFF, SCHOOL_DROP, SCHOOL_PICK,
                         MAYBE, Issue, Plan, Src, Want, source_of)
from .sync_store import ACTIVE, GONE, LIVE, OFF, OwnedRow, READBACK, ROLLED_BACK, SHADOW, SyncStore, when_of, when_text
from .sync_write import (CONFLICT, CREATE, DELETE, RECREATE, UPDATE, Block, CalDavWriter, GoogleWriter, Op,
                         caldav_block, google_block, hash_of, hides, look_of, paced, reconcile, strays,
                         want_hash)

log = logging.getLogger("harness.sync")

# How often each calendar is asked whether anything changed (cheap: an unchanged answer is tiny).
PERSONAL_EVERY = timedelta(minutes=1)
FAMILY_EVERY = timedelta(minutes=2)
FAMILY_EVERY_NIGHT = timedelta(minutes=10)
NIGHT = (time(22, 0), time(6, 0))
FULL_AT = time(3, 0)                   # the nightly full read of both
RENAMES = 10                           # blocks given a new name or look alone in one cycle (sync_write.paced)
PLAN_EVERY = timedelta(minutes=15)     # a plan at least this often, even with nothing read changing
BACK = timedelta(days=1)
AHEAD = timedelta(days=family_copy.AHEAD_DAYS)
# Health items' deadlines, per calendar: past them he gets one line (and one when it clears).
READ_DUE = {FAMILY: timedelta(minutes=15), PERSONAL: timedelta(minutes=45)}
WRITE_DUE = timedelta(hours=1)
BLIND_DUE = timedelta(hours=2)        # a calendar with an event tied to no blocks, before a health item
TOLD = ("read", "write")              # the health items he is told of, and told when they are over
SKEW = FAMILY_EVERY_NIGHT              # one polling skew: the first check past 7 AM is this long after it
GROUP = timedelta(minutes=10)          # read problems that start this close together are one outage
QUIET = (time(22, 0), time(7, 0))     # his night: a line that can wait (_can_wait) waits for the morning
# Guards.
MAX_DELETES = 10                       # more removals than this in one cycle, and over a third of what it owns,
DELETE_SHARE = 1 / 3                   # wait for a full read to agree (a bad read can't empty a calendar)
LEGACY_MAX = 20                        # old blocks it would take off at the switch-over, at most
ROLLBACK_WINDOW = timedelta(hours=24)
ROLLBACK_FAILS = 3                     # failed or conflicting writes in an hour, in the first day: roll back
CYCLE = "cycle|any"                    # the health item for a cycle that raised
# Meta keys.
LAST_PLAN = "sync_last_plan"           # {"at", "hash", "same": how many plans in a row had it}
SHADOW_REPORT = "sync_shadow"          # what shadow mode would have done at its last plan
ROLLED_BUILD = "sync_rolled_build"     # the build that rolled back: a new build starts over in shadow
NIGHTLY = "sync_full_day"              # the local day the nightly full read last ran
FAILS = "sync_fails"                   # [iso times] of failed or conflicting writes in the first day
TOLD_DOWN = "sync_told_down"          # set while he has been told of a problem and not yet that all works again
FAMILY_OFF = "sync_family_off"         # {key: [title, start, the last write before, or None once off]}: copies with additions
FAMILY_LEFT = "sync_family_left"       # {key: what it should say}: copies left to the family that he was told of
RUN_OFF_SAID = "sync_run_off_said"     # {sync_plan.standing(message): when last left off}: the runs he was told of
TOLD_ON = "sync_told_on"               # the build whose activation he was told about


_OTHER = {PERSONAL: FAMILY, FAMILY: PERSONAL}


def _now_utc(now: datetime) -> datetime:
    return now.astimezone(ZoneInfo("UTC"))


class SyncEngine:
    def __init__(self, ledger: Ledger, google, client, *, tz: str, address_fn, name_fn, home_fn, school_fn,
                 work_fn, option_fn, drives=None, places=None, notify=None, build_fn=lambda: ""):
        self.ledger = ledger
        self.store = SyncStore(ledger)
        self.google = google
        self.client = client
        self.tz = tz
        self.address_fn = address_fn        # his Gmail calendar's address, or None
        self.name_fn = name_fn              # his first name for copy titles
        self.home_fn = home_fn
        self.school_fn = school_fn          # the school's street address
        self.work_fn = work_fn              # (days, start, end) or None
        self.option_fn = option_fn          # the sync_mode option: "off" | "shadow"
        self.drives = drives
        self.places = places
        self.notify = notify or (lambda text: None)
        self.build_fn = build_fn
        self.proof = None                   # sync_proof.Proof, set by the caller
        self.held = lambda: False           # the input watch holds Family's refusal back now, set by the caller
        self._next: dict[str, datetime] = {}
        self._dirty = True
        self._busy = False
        self.last_plan: Plan | None = None
        self.last_sources: dict[str, object] = {}
        self._read_at: dict[str, datetime] = {}     # when each calendar was last read whole and clean
        self._failed: set[str] = set()              # calendars whose last read failed: nothing comes off there
        self._unread_said: frozenset = frozenset()  # (cal, resource, reason) last logged as unreadable
        self._blind_said: frozenset = frozenset()   # (cal, resource) unreadable and tied to no uid, last logged
        self._hiding: set[str] = set()              # blocks on Gmail whose name should go, not seen gone yet
        self._hide_waits = google_cal.Waits()       # and when each that failed is tried again
        self._read_clean: set[str] = set()          # calendars read in full and stored since the last cycle, no failure after
        self._when: dict[str, datetime] = {}        # health key -> the earliest moment it is about (_can_wait)

    # -- what the controller asks ------------------------------------------------------------------
    def holds_old(self) -> bool:
        """Whether the old copiers stand aside: while this is active, while its self-test runs, and while
        a roll back hasn't yet taken off every block it still owns (those are retried each tick first)."""
        mode = self.store.mode()
        if mode == ACTIVE or bool(self.proof and self.proof.running()):
            return True
        return mode == ROLLED_BACK and self._unsettled()

    def _unsettled(self) -> bool:
        """A block this owns is still live (its removal at the roll back didn't land yet)."""
        return any(self.store.owned_in(c, live_only=True) for c in CALENDARS)

    def status_line(self) -> str:
        mode = self.store.mode()
        if mode == ACTIVE:
            n = sum(len(self.store.owned_in(c, live_only=True)) for c in CALENDARS)
            return f"Calendar sync: on, {n} blocks kept in step."
        if mode == SHADOW:
            got = self._proof_state()
            return "Calendar sync: checking itself before it takes over" + (f" ({got})." if got else ".")
        if mode == ROLLED_BACK:
            return "Calendar sync: handed back to the old copiers after a problem; the next build tries again."
        return "Calendar sync: off."

    def _proof_state(self) -> str:
        p = self.store.proof() or {}
        if p.get("build") == self.build_fn() and p.get("passed"):
            return "self-test passed"
        if p.get("build") == self.build_fn() and p.get("failed"):
            return "self-test failed: " + str(p.get("why") or "")
        return ""

    # -- the tick ------------------------------------------------------------------------------------
    def tick(self, now: datetime | None = None) -> None:
        if self._busy:
            return                          # single flight
        self._busy = True
        now = now or self.ledger.now()
        try:
            self._tick(now)
        except Exception:
            log.exception("sync: cycle failed")
            try:
                self._raise_once(Issue(CYCLE, "write", "Calendar sync stopped working; it keeps trying.",
                                       now + WRITE_DUE))
                self._health_lines(now)
            except Exception:
                log.exception("sync: its health couldn't be recorded")
        finally:
            self._busy = False

    def _tick(self, now: datetime) -> None:
        option = (self.option_fn() or "shadow").strip().lower()
        mode = self.store.mode()
        if option == "off":
            if mode == ACTIVE:
                self.roll_back("the sync was turned off in the settings", now)
            elif mode == ROLLED_BACK and self._unsettled():
                self._take_off()            # its blocks come off before it hands back
            elif mode != OFF:
                self.store.set_mode(OFF)
            return
        if mode == ROLLED_BACK:
            if self._unsettled():
                self._take_off()         # a roll back isn't done until its blocks are off: the old copiers wait
                if self._unsettled():
                    return
            if self.ledger.get_meta(ROLLED_BUILD) == self.build_fn():
                return
            mode = OFF
        if mode == OFF:
            self.store.set_mode(SHADOW)
            mode = SHADOW
        if not (self.google.configured() and self.client.configured() and self.address_fn()):
            return
        self._recover()
        # A name that should be gone: at the reads, not only at each plan.
        again = self._due(PERSONAL, now) and any(self._hide_waits.due(k, now) for k in self._hiding)
        read_any = self._reads(now)
        if self.proof is not None and self.proof.running():
            self._dirty = True
        last = self._last_plan_at()
        due = read_any or self._dirty or last is None or now - last >= PLAN_EVERY
        if not (due or again):
            self._health_lines(now)
            return
        if not all((self.store.cursor(c) and self.store.cursor(c).complete) for c in CALENDARS):
            self._health_lines(now)
            return
        self._dirty = False
        self._cycle(now, count=due)         # one more try to hide a name is no new failure towards a roll back
        if self.proof is not None:
            self.proof.step(now)
        if self.store.mode() == SHADOW:
            self._maybe_activate(now)
        elif self.store.mode() == ACTIVE:
            self._maybe_roll_back(now)
        self.store.clear_health(CYCLE)      # a clean cycle: one that raised before is over
        self._health_lines(now)

    def poke(self) -> None:
        """Something changed that a plan depends on (a judgment, a place, his words): plan again soon."""
        self._dirty = True
        for cal in CALENDARS:
            self._next.pop(cal, None)

    # -- reads ----------------------------------------------------------------------------------------
    def _due(self, cal: str, now: datetime) -> bool:
        at = self._next.get(cal)
        return at is None or now >= at

    def _every(self, cal: str, now: datetime) -> timedelta:
        if self.proof is not None and self.proof.running():
            return timedelta(seconds=20)
        if cal == PERSONAL:
            return PERSONAL_EVERY
        local = now.astimezone(ZoneInfo(self.tz)).time()
        night = local >= NIGHT[0] or local < NIGHT[1]
        return FAMILY_EVERY_NIGHT if night else FAMILY_EVERY

    def _full_due(self, now: datetime) -> bool:
        local = now.astimezone(ZoneInfo(self.tz))
        return local.time() >= FULL_AT and self.ledger.get_meta(NIGHTLY) != local.date().isoformat()

    def _reads(self, now: datetime) -> bool:
        """Each calendar that's due is read. True when a read changed the view."""
        nightly = self._full_due(now)
        changed = False
        for cal in CALENDARS:
            if not (self._due(cal, now) or nightly):
                continue
            self._next[cal] = now + self._every(cal, now)
            cur = self.store.cursor(cal)
            full = nightly or cur is None or not cur.complete or not (cur.token or cur.ctag)
            cursor = {"token": cur.token, "ctag": cur.ctag} if cur is not None else {}
            if cal == PERSONAL:
                got = sync_read.read_personal(self.google, self.address_fn(), cursor, full=full)
            else:
                got = sync_read.read_family(self.client, cursor, full=full)
            changed = self._take(cal, got, now) or changed
        if nightly:
            with self.ledger.tx() as db:
                self.ledger.set_meta(NIGHTLY, now.astimezone(ZoneInfo(self.tz)).date().isoformat(), db)
        return changed

    def _take(self, cal: str, got: sync_read.Read, now: datetime) -> bool:
        key = f"read|{cal}"
        if not got.complete:
            name = "your Gmail calendar" if cal == PERSONAL else "the Family calendar"
            detail = f"Calendar sync couldn't read {name}: {got.why or 'no answer'}."
            was = self.store.health(key)
            if was is not None and not was.told_at and "iCloud refused" in was.detail \
                    and "iCloud refused" not in detail:
                self.store.clear_health(key)        # another problem now, and this one is told here
            self._raise_once(Issue(key, "read", detail, now + READ_DUE[cal]))
            self._failed.add(cal)
            self._read_clean.discard(cal)
            return False
        self.store.clear_health(key)
        self._failed.discard(cal)
        self._read_clean.discard(cal)               # clean again only once a full read is stored (below)
        self._read_at[cal] = now
        if got.unchanged and not got.full:
            return False
        rows = self.store.source(cal)
        view = sync_read.apply({rid: r.raw for rid, r in rows.items()}, got)
        etags = {rid: r.etag for rid, r in rows.items()}
        etags.update({rid: etag for rid, (etag, _) in got.upserts.items()})
        gone = set(got.removed) | sync_read.our_tombstones(got)
        with self.ledger.tx() as db:
            if got.full:
                self.store.replace_source(cal, [(rid, raw, etags.get(rid, "")) for rid, raw in view.items()], db=db)
            else:
                for rid, (etag, raw) in got.upserts.items():
                    if rid in view:
                        self.store.put_source(cal, rid, raw, etag, db=db)
                for rid in set(rows) - set(view):
                    self.store.remove_source(cal, rid, db=db)
            cursor = got.cursor or {}
            self.store.set_cursor(cal, token=cursor.get("token") or "", ctag=cursor.get("ctag") or "",
                                  full_at=iso(now) if got.full else None, complete=True, db=db)
            if cal == PERSONAL:
                self._hand_deleted(gone, db)
        if got.full:
            self._read_clean.add(cal)
        return True

    def _hand_deleted(self, gone: set[str], db) -> None:
        """A Personal block of ours that Google now says is deleted, which this didn't delete: he took it
        off by hand, so that one day of it stays off (an exception), and it isn't made again."""
        for ext in sorted(gone):
            row = self.store.owned_by_ext(ext)
            if row is None or not row.live or row.cal != PERSONAL:
                continue
            if any(j.key == row.key for j in self.store.unresolved(PERSONAL)):
                continue                    # a write of ours to it isn't settled: not his doing
            self.store.add_exception(row.role, row.day, row.source, "deleted by hand", db=db)
            self.store.mark_gone(row.key, db=db)
            self.ledger.event("sync_exception", {"role": row.role, "day": row.day}, db=db)

    def _recover(self) -> None:
        """Writes left unsettled by a restart are settled by reading their exact ids first."""
        for writer in self._writers().values():
            if writer is not None and self.store.unresolved(writer.cal):
                writer.recover()

    # -- the plan ------------------------------------------------------------------------------------
    def _views(self) -> dict[str, dict[str, str]]:
        return {cal: {rid: r.raw for rid, r in self.store.source(cal).items()} for cal in CALENDARS}

    def _cfg(self) -> sync_plan.Cfg:
        work = self.work_fn() or (frozenset(range(5)), time(8, 0), time(18, 0))
        return sync_plan.Cfg(name=(self.name_fn() or "").strip(), tz=self.tz, home=(self.home_fn() or "").strip(),
                             work_days=work[0], work_start=work[1], work_end=work[2],
                             school_place=(self.school_fn() or "").strip())

    def _drive(self, origin: str, dest: str) -> float | None:
        if self.drives is None:
            return None
        home = (self.home_fn() or "").strip()
        got = self.drives.between(HOME if origin == home else origin, HOME if dest == home else dest)
        return float(got) if isinstance(got, (int, float)) else None

    def _at_school(self, src: Src, until: datetime) -> Src:
        """A school event at only a town or a street: its runs go to the school, so the planner sees no place."""
        only_area = getattr(self.drives, "only_area", None)
        if only_area is None or self.places is None or src.all_day \
                or sync_plan._utc(src.start, ZoneInfo(self.tz)) >= until:
            return src
        _, unknown = self.places.resolve(src.location)
        return replace(src, location="") if unknown and only_area(src.location) else src

    def _place(self, location: str) -> str | None:
        if not location.strip():
            return None
        if is_online(location):
            return sync_plan.ONLINE
        if self.places is None:
            return None
        find = getattr(self.drives, "find_place", None)
        found, _ = self.places.resolve(location, find=find)
        if found:
            return found
        # His book says to skip it, or the map has nothing and the book will ask: no drive is guessed.
        return None

    def plan_now(self, now: datetime) -> tuple[Plan, dict]:
        views = self._views()
        start, end = now - BACK, now + AHEAD
        unread: dict[str, set[str]] = {cal: set() for cal in CALENDARS}
        why: dict[str, dict[str, str]] = {cal: {} for cal in CALENDARS}
        personal = sync_read.expand_personal(views[PERSONAL], self.address_fn(), start, end, self.tz,
                                             unreadable=unread[PERSONAL], reasons=why[PERSONAL])
        # A date this put on Family from his mail is private here, as one Google found there is.
        mailed = {f"hm-{r['key']}" for r in self.ledger.db.execute("SELECT key FROM mail_dates WHERE state LIKE 'fam%'")}
        mailed |= calendar_change.mail_uids(self.ledger)
        family = [replace(s, private=s.private or s.uid in mailed) for s in sync_read.expand_family(
            views[FAMILY], start, end, self.tz, unreadable=unread[FAMILY], reasons=why[FAMILY])]
        self._say_unreadable(unread, why)
        # An event a read couldn't place is absent from the expansion: without this its blocks would look
        # orphaned and come off. Each block owned for it stays exactly as it is until it reads again.
        resolved = {cal: sync_read.resolve_uids(cal, views[cal], unread[cal]) for cal in CALENDARS}
        held = frozenset(f"{cal}|{uid}" for cal in CALENDARS for uid in resolved[cal][0])
        # One that maps to no uid can't be tied to its blocks: nothing on the other calendar is sent this
        # cycle, as for an incomplete read.
        unmapped = {cal: resolved[cal][1] for cal in CALENDARS}
        self._say_blind(unmapped)
        classes = sync_classes.classes(self.ledger, family, views[FAMILY], self.tz, self.name_fn() or "")
        planned = personal
        if self.proof is not None:
            for s in family:
                if self.proof.is_test(s):
                    classes[s.key] = CLS_KIDS      # the self-test's Family event: a kids block, by fiat
            planned = [self.proof.for_plan(s) for s in personal]
        if self.drives is not None:
            self.drives.begin()
        until = sync_plan.school_horizon(now, self.tz)
        goes = [self._at_school(s, until) if classes.get(s.key) == CLS_SCHOOL else s for s in family]
        world = sync_plan.World(personal=planned, family=goes, classes=classes,
                                exceptions=self.store.exceptions(), cfg=self._cfg(), now=now, kept=self._kept(),
                                held=held)
        plan = sync_plan.plan(world, drive=self._drive, place=self._place)
        plan.blind = frozenset(cal for cal in CALENDARS if unmapped[cal])
        plan.bare = frozenset(f"{cal}|{uid}" for cal in CALENDARS for uid in sync_read.resolve_uids(
            cal, views[cal], {r for r in unread[cal] if sync_read.says_private(cal, views[cal].get(r) or "")})[0])
        sources = {s.key: s for s in personal + family}
        return plan, sources

    def _say_unreadable(self, unread: dict[str, set[str]], why: dict[str, dict[str, str]]) -> None:
        """Each event a read couldn't place, logged with its resource and reason once, when the set of them
        changes (not every cycle); and once when one reads again."""
        now = frozenset((cal, rid, why[cal].get(rid, "")) for cal in CALENDARS for rid in unread[cal])
        if now == self._unread_said:
            return
        for cal, rid, reason in sorted(now - self._unread_said):
            name = "Gmail" if cal == PERSONAL else "Family"
            log.warning("sync: a %s event can't be read, so its blocks are kept as they are: %s (%s)",
                        name, rid, reason or "unreadable")
        for cal, rid, _ in sorted(self._unread_said - now):
            if not any(c == cal and r == rid for c, r, _ in now):
                log.info("sync: %s reads again", rid)
        self._unread_said = now

    def _say_blind(self, unmapped: dict[str, set[str]]) -> None:
        """Unreadable resources that map to no event, logged once when the set of them changes."""
        now = frozenset((cal, rid) for cal in CALENDARS for rid in unmapped[cal])
        if now == self._blind_said:
            return
        for cal in CALENDARS:
            mine = sorted(rid for c, rid in now if c == cal)
            name = "Gmail" if cal == PERSONAL else "Family"
            if mine:
                log.warning("sync: %d %s events can't be read or tied to their blocks, so no block on the other "
                            "calendar is made, changed or removed until they read again: %s", len(mine), name, ", ".join(mine))
            elif any(c == cal for c, _ in self._blind_said):
                log.info("sync: every unreadable %s event is tied to its blocks again", name)
        self._blind_said = now

    def _blind_health(self, plan: Plan, now: datetime) -> None:
        """A calendar blind (see _say_blind) for over two hours: one health item, cleared when it reads clean.
        Cleared only on a clean read: a full one of that calendar that completed and was stored since the last cycle,
        with nothing failing after it, and no unmapped unreadable resource. A failed, skipped, incomplete, incremental
        or unchanged read keeps both."""
        read = set(self._read_clean)
        self._read_clean.clear()
        for cal in CALENDARS:
            key = f"blind|{cal}"
            since = self.store.blind_since(cal)     # kept in the store: a restart doesn't start the clock over
            unsure = cal not in read and since is not None   # no clean read this cycle: still counted as blind
            if cal not in plan.blind and not unsure:
                if since is not None:
                    self.store.set_blind_since(cal, None)
                self.store.clear_health(key)
                continue
            if since is None:
                since = now
                self.store.set_blind_since(cal, now)
            if now - since >= BLIND_DUE:
                name = "your Gmail calendar" if cal == PERSONAL else "the Family calendar"
                self._raise_once(Issue(key, "read", f"Some calendar changes are waiting because an event on "
                                                    f"{name} can't be read.", now))

    def _kept(self) -> frozenset[str]:
        """The blocks followed if there, never added. The copies already on Family, for a copy inside a trip:
        the want keys of the copies this keeps live, and the old copier's live copies' keys (family_copy._key).
        And the school runs already on Gmail, for a run of last week (0.28.3)."""
        keys = {k for k, r in self.store.owned_in(FAMILY, live_only=True).items() if r.role == COPY}
        keys |= {r["key"] for r in self.ledger.db.execute("SELECT key FROM family_copies WHERE state='live'")}
        keys |= {k for k, r in self.store.owned_in(PERSONAL, live_only=True).items()
                 if r.role in (SCHOOL_DROP, SCHOOL_PICK)}
        return frozenset(keys)

    def _cycle(self, now: datetime, count: bool = True) -> None:
        plan, sources = self.plan_now(now)
        self.last_plan, self.last_sources = plan, sources
        self._issues(plan, now)
        self._blind_health(plan, now)
        mode = self.store.mode()
        fence = self.store.fence()          # the cycle's: a mode change from here on sends nothing more
        views = self._views()
        etags = {cal: {rid: r.etag for rid, r in self.store.source(cal).items()} for cal in CALENDARS}
        report: dict = {"at": iso(now), "ops": {}, "wants": len(plan.wants)}
        writers = self._writers()
        failures, why = 0, ""
        soon = [datetime.max.replace(tzinfo=ZoneInfo("UTC"))]     # when each block a write failed for begins
        self._hide_waits.prune(now)
        for cal in CALENDARS:
            wants = {k: w for k, w in plan.wants.items() if w.cal == cal}
            owned = self.store.owned_in(cal)
            if mode == SHADOW:
                def test(source: str) -> bool:
                    return self.proof is not None and self.proof.is_test_key(source, sources)
                shadow_ops = reconcile(cal, wants, {}, {}, lambda row: False)
                for op in shadow_ops:
                    name = f"{op.kind}:{op.want.role if op.want else 'block'}"
                    report["ops"][name] = report["ops"].get(name, 0) + 1
                # Shadow writes only for its self-test: its test events' wants, and its own test blocks.
                # A block left from an earlier active spell (one he edited, kept at a roll back) is never touched.
                wants = {k: w for k, w in wants.items() if test(w.source)}
                owned = {k: r for k, r in owned.items() if test(r.source)}
            actual = self._actual(cal, views[cal], etags[cal], owned)
            if cal == FAMILY and mode == ACTIVE:
                self._left(wants, owned, actual, views[cal], sources, now)
            ops = reconcile(cal, wants, owned, actual, lambda row: self._may_delete(row, sources), held=plan.holds)
            if _OTHER[cal] in plan.blind:
                # An unreadable event on the other calendar that can't be tied to its blocks: nothing here
                # is sent this cycle (no create either: a block made under a new key would sit beside the
                # old one it can't take off), as for an incomplete read. Only a name still comes off.
                ops = [o for o in ops if hides(o) or o.kind not in (CREATE, RECREATE, UPDATE, DELETE)]
            ops = self._guard_deletes(cal, ops, owned, now)
            if cal == FAMILY and mode == ACTIVE:
                self._coming_off([o for o in ops if o.kind == DELETE], actual, views[cal])
            if cal == PERSONAL:
                for k, r in owned.items() if plan.bare else ():
                    b, title = actual.get(r.ext_id), sync_plan.PLAIN_TITLES.get(r.role)
                    if title and source_of(r.source) in plan.bare and b and not b.cancelled and b.title != title:
                        ops.append(Op(UPDATE, cal, k, Want(cal, k, r.role, title, r.start, r.end, r.all_day, r.source, r.day,
                                                           free=r.role == MAYBE), r, b.etag or r.etag))
                ops = paced(ops, RENAMES)
                # One just written is seen gone only by a read made since (_actual).
                wrote = {k for k, r in owned.items() if r.live and r.ext_id in actual and actual[r.ext_id].wrote}
                self._hiding = {o.key for o in ops if hides(o)} | self._hiding & wrote
            writer = writers.get(cal)
            if writer is None:
                continue
            for op in ops:
                if hides(op) and not self._hide_waits.due(op.key, now):
                    continue
                got = writer.apply(op, fence)
                if got.state == READBACK:
                    self._hiding.discard(op.key)
                    self._hide_waits.over(op.key)
                elif hides(op):
                    self._hide_waits.failed(op.key, now)
                if got.state in ("failed", "conflict", "unknown"):
                    failures += 1
                    soon += [self._moment(b.start) for b in (op.want, op.row) if b is not None]   # a move: either end
                    why = (self.google.holding() or got.why) if cal == PERSONAL else why
                    log.warning("sync: %s %s on %s: %s", op.kind, op.want.role if op.want else "", cal, got.why)
                if op.kind in (CREATE, RECREATE, UPDATE, DELETE):
                    self.ledger.event("sync_write", {"cal": cal, "op": op.kind, "state": got.state})
        if mode == ACTIVE:
            self._came_off(now)
        if failures:
            why = f": {why}" if why.startswith("Google") else ""
            self._when["write|any"] = min(soon)
            urgent = self._night(now) and not self._later("write", min(soon), now)
            issue = Issue("write|any", "write", "Calendar sync couldn't make some changes"
                          f"{why}; it keeps trying.", now if urgent else now + WRITE_DUE)
            self._raise_once(issue)
            self.store.raise_health(issue)      # one already open: its latest reason, and due now if urgent
            if count:
                self._count_fails(now, failures)
        elif not self._hiding:              # one waiting for its next try isn't over
            self.store.clear_health("write|any")
        digest = hashlib.sha256(json.dumps(sorted((k, w.title, str(w.start), str(w.end))
                                                  for k, w in plan.wants.items())).encode()).hexdigest()[:16]
        last = self._meta(LAST_PLAN)
        same = (last.get("same", 0) + 1) if last.get("hash") == digest else 1
        with self.ledger.tx() as db:
            self.ledger.set_meta(LAST_PLAN, json.dumps({"at": iso(now), "hash": digest, "same": same}), db)
            if mode == SHADOW:
                self.ledger.set_meta(SHADOW_REPORT, json.dumps(report, sort_keys=True), db)

    def _actual(self, cal: str, view: dict[str, str], etags: dict[str, str],
                owned: dict[str, OwnedRow]) -> dict[str, Block]:
        """What a read found now for each live block this owns, by its id (Google) or href (Family)."""
        out: dict[str, Block] = {}
        read_at = self._read_at.get(cal)
        for row in owned.values():
            if not row.live:
                continue
            rid = row.ext_id if cal == PERSONAL else caldav.href_path(row.href or row.ext_id)
            if read_at is not None and row.written_at and datetime.fromisoformat(row.written_at) >= read_at:
                # Written since this calendar was last read: the view can't show it yet, so it is as
                # written (else a cycle before the next read would make it again, or "put back" a move).
                out[rid] = Block(row.title, row.start, row.end, row.all_day, row.etag, wrote=row.written_hash)
                continue
            raw = view.get(rid)
            if raw is None:
                continue
            if cal == PERSONAL:
                try:
                    block = google_block(json.loads(raw))
                except ValueError:
                    block = None
            else:
                # One there that can't be read isn't gone: left as it is, never made again over it.
                block = caldav_block(raw, etags.get(rid, "")) or Block(row.title, row.start, row.end, row.all_day,
                                                                       theirs=True)
            if block is not None:
                out[rid] = block
        return out

    def _left(self, wants: dict, owned: dict, actual: dict, view: dict, sources: dict, now: datetime) -> None:
        """A Family copy the family made their own (Block.theirs) is left as it is. Once its event no longer matches
        it, Family shows a wrong time: he is told once for each such change, by day. The family is asked nothing.
        One that is over stays on Family when something was added to it, and is theirs from then on."""
        said, left, how = self._meta(FAMILY_LEFT), {}, {}
        for k, row in list(owned.items()):
            rid, want = caldav.href_path(row.href or row.ext_id), wants.get(k)
            block = actual.get(rid)
            if not row.live or block is None or block.cancelled:
                continue
            if want is None and self._moment(row.end) < now and (
                    block.theirs or block.title != row.title or caldav.added(view.get(rid, ""))):
                self.store.mark_gone(k)
                del owned[k]
            elif block.theirs and (
                    strays(row, want, block) if want is not None else self._may_delete(row, sources)):
                left[k] = want_hash(want) if want is not None else "off"
                how[k] = (" (cancelled, or moved more than 60 days out)" if row.source not in sources else
                          " (no longer one to copy)") if want is None else " (renamed)" if (
                    row.start, row.end) == (want.start, want.end) else " (moved)"
        new = [(owned[k].title, owned[k].start, how[k]) for k in sorted(left) if said.get(k) != left[k]]
        if new and (self._night(now) or not self._send(self._copies_line(
                "Changed on your Gmail but not on Family, where someone made it repeat, invited people or it can't be "
                "read: {}. I left it as it is.", new))):
            return
        if left != said:
            with self.ledger.tx() as db:
                self.ledger.set_meta(FAMILY_LEFT, json.dumps(left), db)

    def _coming_off(self, ops: list[Op], actual: dict, view: dict) -> None:
        """Before the removals are sent: which of them take off something a family member added. Kept until he is told,
        through a lost answer or a restart; a removal that never happened isn't kept."""
        waiting = {j.key for j in self.store.unresolved(FAMILY)}
        off = {k: v for k, v in self._off().items() if v[2] is None or k in waiting}
        for o in ops:
            rid = caldav.href_path(o.row.href or o.row.ext_id)
            block = actual.get(rid)
            if o.key not in off and block is not None and (
                    block.title != o.row.title or caldav.added(view.get(rid, ""))):
                last = max((j.id for j in self.store.journal_for(o.key)), default=0)
                off[o.key] = [o.row.title, when_text(o.row.start), last]
        self._keep_off(off)

    def _came_off(self, now: datetime) -> None:
        """One quiet line, by day, for all that came off with something added to them: once for each removal."""
        off = self._off()
        done = [(v[0], when_of(v[1]), "") for v in off.values() if v[2] is None]
        if done and not self._night(now) and self._send(self._copies_line(
                "Taken off Family, with what someone had added to it: {}.", done)):
            off = {k: v for k, v in off.items() if v[2] is not None}
        self._keep_off(off)

    def _off(self) -> dict:
        """Off only once a removal sent since was read back: a copy let go of for another reason is still on Family."""
        return {k: [title, start, None if last is None or any(
            j.op == DELETE and j.state == READBACK and j.id > last for j in self.store.journal_for(k)) else last]
            for k, (title, start, last) in self._meta(FAMILY_OFF).items()}

    def _keep_off(self, off: dict) -> None:
        if off != self._meta(FAMILY_OFF):
            with self.ledger.tx() as db:
                self.ledger.set_meta(FAMILY_OFF, json.dumps(off), db)

    def _copies_line(self, words: str, copies: list[tuple]) -> str:
        """One line for all of them: each by its name, its day and what happened."""
        zone = ZoneInfo(self.tz)
        return render.family_text(render.defang(render.no_dashes(words.format(
            "; ".join(f"{title} on {sync_plan._at(start, zone)}{how}" for title, start, how in copies)))))

    def _may_delete(self, row: OwnedRow, sources: dict) -> bool:
        """An owned block with no want comes off only with both calendars read whole (the reconcile runs
        only then), and only when its source is gone or no longer gives it (a rule reason). Nothing comes
        off a calendar whose last read failed: what is on it now isn't known. Nor does a block whose source
        is there but couldn't be read (Plan.held)."""
        if row.cal in self._failed:
            return False
        if self.last_plan is not None and self.last_plan.holds(row.source):
            return False                    # its source couldn't be read: kept as it is
        if self.last_plan is not None and _OTHER.get(row.cal) in self.last_plan.blind:
            return False                    # an unreadable event there can't be tied to its blocks
        return all((self.store.cursor(c) and self.store.cursor(c).complete) for c in CALENDARS)

    def _guard_deletes(self, cal: str, ops: list[Op], owned: dict[str, OwnedRow], now: datetime) -> list[Op]:
        deletes = [o for o in ops if o.kind == DELETE]
        live = sum(1 for r in owned.values() if r.live)
        if len(deletes) > MAX_DELETES and len(deletes) > live * DELETE_SHARE:
            def fresh(c: str) -> bool:
                cur = self.store.cursor(c)
                return bool(cur and cur.full_at and now - datetime.fromisoformat(cur.full_at) < timedelta(minutes=5))
            if not all(fresh(c) for c in CALENDARS):
                # Many removals at once: hold them until a full read agrees (one is asked for now). Both
                # calendars: what these follow (a copy's source is on Personal) may be on the other one.
                for c in CALENDARS:
                    self._next.pop(c, None)
                    self.store.set_cursor(c, complete=False)
                log.warning("sync: %d removals on %s held for a full read", len(deletes), cal)
                return [o for o in ops if o.kind != DELETE]
        return ops

    def _writers(self) -> dict:
        address = self.address_fn()
        return {PERSONAL: GoogleWriter(self.google, address, self.store, self.tz) if address else None,
                FAMILY: CalDavWriter(self.client, self.store)}

    # -- health ---------------------------------------------------------------------------------------
    def _raise_once(self, issue: Issue) -> None:
        """An engine problem: one still open keeps its first deadline, so a problem that goes on is told
        when that passes (raising it again each cycle would move the deadline on for ever). One that is back
        before he was told it was over (_health_lines) is one he knows of."""
        h = self.store.health(issue.key)
        if h is None or h.cleared_at:
            self.store.raise_health(issue)
            if h is not None and h.told_at and h.detail == issue.detail:
                self.store.told(issue.key)

    def _issues(self, plan: Plan, now: datetime) -> None:
        kinds = {"unplaced", "impossible", "unclassified", RUN_OFF}
        open_ = {h.key for h in self.store.open_health() if h.kind in kinds}
        self._when = {k: v for k, v in self._when.items() if k in plan.issues or not k.startswith(RUN_OFF)}
        for issue in plan.issues.values():
            h = self.store.health(issue.key) if issue.kind == RUN_OFF else None
            if h is not None and h.told_at and not h.cleared_at and h.detail != issue.detail:
                self.store.clear_health(issue.key)      # its words changed: weighed again against what he was told
            self.store.raise_health(issue)
            if issue.when is not None:
                self._when[issue.key] = issue.when
        for key in open_ - set(plan.issues):
            self.store.clear_health(key)

    def _moment(self, when) -> datetime:
        return when if isinstance(when, datetime) else datetime.combine(when, time(0), ZoneInfo(self.tz))

    def _night(self, now: datetime) -> bool:
        return not (QUIET[1] <= now.astimezone(ZoneInfo(self.tz)).time() < QUIET[0])

    def _can_wait(self, h, now: datetime) -> bool:
        """At night (QUIET), whether a line can wait for the morning (_later)."""
        return self._night(now) and self._later(h.kind, self._when.get(h.key), now)

    def _later(self, kind: str, when, now: datetime) -> bool:
        """A read or blind line can wait; a left-off run or a write failure only when what it is about begins after
        the first check past 7 AM. A write failure whose time isn't known (a restart) can't."""
        if kind == "read":
            return True
        if when is None:
            return kind != "write"
        local = now.astimezone(ZoneInfo(self.tz))
        day = local.date() + timedelta(days=local.time() >= QUIET[0])
        return when > datetime.combine(day, QUIET[1], ZoneInfo(self.tz)) + SKEW

    def _send(self, text: str) -> bool:
        """Whether a line went out: one that didn't is not recorded as said, and is tried again next cycle."""
        try:
            self.notify(text)
            return True
        except Exception as e:
            log.warning("sync: a line couldn't be sent: %s", e)
            return False

    def _health_lines(self, now: datetime) -> None:
        """Past its deadline, one line, with any read problem that began within GROUP of it: a lost network is one
        line, not one for each calendar, and a read problem that began with one he was told of is that one. One
        more when nothing is wrong any more, never while something still is. At night (QUIET) what can wait
        (_can_wait) does, and what is over by morning is never said. A line is recorded as said only once it went
        out, with what it settles: one that fails is tried again; a restart in between may say it twice. Planner
        issues (a place not known yet) aren't told here: Cain asks for places through the place book, and they clear
        on their own. The one planner issue he is told of is a school run left off (_run_off_lines)."""
        self._run_off_lines(now)

        def waits(h) -> bool:       # a refused password is untold here while it's held, and clears unsaid
            return self._can_wait(h, now) or (
                h.kind == "read" and "iCloud refused" in h.detail and self.held())
        due = [h for h in self.store.due_untold(now) if h.kind != RUN_OFF and not waits(h)]
        known = [h for h in self.store.open_health() + self.store.cleared_told() if h.kind in TOLD and h.told_at]

        def near(a, b) -> bool:     # only read problems are one outage
            return a.kind == b.kind == "read" and abs(
                datetime.fromisoformat(a.first_at) - datetime.fromisoformat(b.first_at)) <= GROUP
        fresh = [h for h in due if h.kind in TOLD and not any(near(h, k) for k in known)]
        fresh += [h for h in self.store.open_health() if h.kind in TOLD and h.told_at is None and h not in due
                  and not waits(h) and any(near(h, f) for f in fresh)]
        silent = {h.key for h in due if h not in fresh}
        if silent:
            with self.ledger.tx() as db:
                for key in silent:
                    self.store.told(key, db)
        if fresh and self._send("\n\n".join(h.detail for h in fresh)):
            with self.ledger.tx() as db:
                for key in dict.fromkeys(h.key for h in fresh):
                    self.store.told(key, db)
                self.ledger.set_meta(TOLD_DOWN, "1", db)
        over = self.store.cleared_told()
        still = any(h.kind in TOLD for h in self.store.open_health())
        quiet = self._night(now)
        if still or quiet:
            over = [h for h in over if h.kind not in TOLD]      # said once the last of them is over, by day
        # The mark, and not the row alone: a problem back at night in other words starts its row over as not told.
        say = not (still or quiet) and bool(self.ledger.get_meta(TOLD_DOWN) or any(h.kind in TOLD for h in over))
        if not (over or say) or (say and not self._send("Calendar sync is working again.")):
            return
        with self.ledger.tx() as db:
            if say:
                self.ledger.set_meta(TOLD_DOWN, "", db)
            for h in over:
                self.store.forget_health(h.key, db)

    def _run_off_lines(self, now: datetime) -> None:
        """School runs left off because he can't do both (sync_plan._one_run_at_a_time): one message for all that
        are new. Only while this keeps his calendar (in shadow nothing is on it yet). A run of a series is kept by
        its slot (sync_plan.run_slot: the series, the run, the weekday) with the words last told for it, for 30 days
        after it was last left off: the same run a later week in the same words isn't said again, and words other
        than the last told ones are, every time. A one-off is kept as itself: said whatever a series says, and not
        again in the same words (a drive time that failed to look up, a restart). At night one that can wait does."""
        if self.store.mode() != ACTIVE:
            return
        new = [h for h in self.store.due_untold(now) if h.kind == RUN_OFF and not self._can_wait(h, now)]
        if not new:
            return
        def fresh(at) -> bool:
            try:
                return now - datetime.fromisoformat(at) < timedelta(days=30)
            except (TypeError, ValueError):
                return False        # no time kept: as if never said
        kept = self._meta(RUN_OFF_SAID)
        said = {k: v for k, v in kept.items() if isinstance(v, dict) and fresh(v.get("at", ""))}
        legacy = {k for k, v in kept.items() if isinstance(v, str) and fresh(v)}     # the earlier form: {words: when}
        before = {sync_plan.standing(k) for k in legacy}
        texts, weekly = [], False
        for h in sorted(new, key=lambda h: (self._when.get(h.key, now), h.key)):     # a later week after an earlier
            series = sync_plan.run_slot(h.key, h.detail)
            slot, words = series or h.key, sync_plan.standing(h.detail)     # a one-off: its own run, never another
            told = words in before if series else h.detail in legacy
            last = said.get(slot, {}).get("text", words if told else None)
            if last != words:
                texts.append(h.detail)        # each change in turn: A, B, A ends on A
                weekly = weekly or series is not None
            said[slot] = {"text": words, "at": iso(now)}
        # Titles come from a shared calendar: made safe as everywhere else he sees one.
        if texts and not self._send(
                "\n\n".join(render.family_text(render.defang(render.no_dashes(t))) for t in texts)
                + ("\n\nIf one is left off again in a later week, I'll only say so if something about it changed."
                   if weekly else "")):
            return
        with self.ledger.tx() as db:
            self.ledger.set_meta(RUN_OFF_SAID, json.dumps(said), db)
            for key in dict.fromkeys(h.key for h in new):
                self.store.told(key, db)

    # -- switch-over ----------------------------------------------------------------------------------
    def _meta(self, key: str) -> dict:
        try:
            got = json.loads(self.ledger.get_meta(key) or "{}")
        except ValueError:
            return {}
        return got if isinstance(got, dict) else {}

    def _last_plan_at(self) -> datetime | None:
        at = self._meta(LAST_PLAN).get("at")
        return datetime.fromisoformat(at) if at else None

    def ready(self) -> tuple[bool, str]:
        p = self.store.proof() or {}
        if p.get("build") != self.build_fn() or not p.get("passed"):
            return False, "the self-test hasn't passed on this build"
        if self._meta(LAST_PLAN).get("same", 0) < 2:
            return False, "two plans in a row haven't agreed yet"
        if self.last_plan is None:
            return False, "no plan yet"
        return True, ""

    def _maybe_activate(self, now: datetime) -> None:
        ok, _ = self.ready()
        if not ok:
            return
        adopted, legacy = self._adoption(self.last_plan)
        if len(legacy) > LEGACY_MAX:
            self._raise_once(Issue("switch|legacy", "switch", f"Calendar sync didn't take over: it would "
                                    f"take off {len(legacy)} old blocks at once.", now + WRITE_DUE))
            return
        # A switch-over held before (too many old blocks then) is settled now: left open past its deadline it
        # would read as a problem of the first day and roll straight back.
        self.store.clear_health("switch|legacy")
        with self.ledger.tx() as db:
            for row in adopted + legacy:
                self.store.upsert_owned(row, db=db)
            self.ledger.event("sync_activated", {"adopted": len(adopted), "legacy": len(legacy)}, db=db)
        self.store.set_mode(ACTIVE)
        self._dirty = True
        log.info("sync: active; %d old blocks kept as they are, %d to come off", len(adopted), len(legacy))
        if self.ledger.get_meta(TOLD_ON) != self.build_fn():
            with self.ledger.tx() as db:
                self.ledger.set_meta(TOLD_ON, self.build_fn(), db)
            self.notify("The new calendar sync is on. Changes on either calendar now follow within a few minutes.")

    def _adoption(self, plan: Plan) -> tuple[list[OwnedRow], list[OwnedRow]]:
        """The old copiers' blocks, as their tables list them and a read still finds them: each that
        matches a want (same calendar, times and old words) becomes that want's, renamed in place later, and so does
        a copy made for the same event, whatever was typed on it; each other one comes off, unless the family added to
        it. Blocks in neither table (his own, a requested add) are never touched."""
        views = self._views()
        etags = {cal: {rid: r.etag for rid, r in self.store.source(cal).items()} for cal in CALENDARS}
        owned = {r.ext_id for c in CALENDARS for r in self.store.owned_in(c, live_only=True).values()}
        free = {k: w for k, w in plan.wants.items() if self.store.owned(k) is None or not self.store.owned(k).live}
        by_shape: dict[tuple, str] = {}     # by its words and times alone, as each block is looked up; its look apart
        for k, w in free.items():
            title = sync_plan.PLAIN_TITLES.get(w.role, w.title)
            by_shape.setdefault((w.cal, hash_of(title, w.start, w.end, w.all_day)), k)
        now = iso(self.ledger.now())
        adopted, legacy = [], []
        # The old copier records href "" for each copy it makes itself (hand=0): it put it at its uid's
        # href (put_copy). One it found on Family (hand=1) carries the href it was found at.
        old = []
        names, of = {}, {w.source: k for k, w in free.items() if w.cal == FAMILY}
        made_for = {family_copy._key(s.occurrence()): of[s.key] for s in self.last_sources.values() if s.key in of}
        for r in self.ledger.db.execute("SELECT key, uid, href, hand, title FROM family_copies WHERE state='live'"):
            href = r["href"] or (self.client.href_for(r["uid"]) if r["uid"] else "")
            if href:
                names[href] = (r["title"], made_for.get(r["key"]))
                old.append((FAMILY, href, href))
        old += [(PERSONAL, r["event_id"], "") for r in self.ledger.db.execute(
            "SELECT event_id FROM family_gmail WHERE state='live' AND event_id!=''")]
        for cal, ext, href in old:
            rid = ext if cal == PERSONAL else caldav.href_path(href)
            raw = views[cal].get(rid)
            if raw is None or ext in owned:
                continue
            try:
                block = google_block(json.loads(raw)) if cal == PERSONAL else caldav_block(raw, etags[cal].get(rid, ""))
            except ValueError:
                block = None
            if block is None or block.cancelled:
                continue
            h = block.words_hash()
            title, same = names.get(ext, ("", None))
            key = same or by_shape.pop((cal, h), None)
            key = None if any(key == r.key for r in adopted) else key
            etag = block.etag or etags[cal].get(rid, "")
            if key is not None:
                w = plan.wants[key]
                # One that already is as the want is, is kept as it is; else its name and look are put right once.
                said = want_hash(w) if w.title == block.title and look_of(w) == block.look(w.free) else h
                adopted.append(OwnedRow(key, cal, rid, href if cal == FAMILY else "", etag, 0, w.role, title or block.title,
                                        w.start, w.end, w.all_day, w.source, w.day, LIVE, now, said))
            elif cal == PERSONAL or not (block.theirs or caldav.added(raw) or block.title != title):
                legacy.append(OwnedRow(f"legacy|{cal}|{rid}", cal, rid, href if cal == FAMILY else "", etag, 0,
                                       "legacy", block.title, block.start, block.end, block.all_day, "", "",
                                       LIVE, now, h))
        return adopted, legacy

    def _count_fails(self, now: datetime, n: int) -> None:
        if self.store.mode() != ACTIVE:
            return
        at = self.store.activated_at()
        if at is None or now - at > ROLLBACK_WINDOW:
            return
        got = [t for t in json.loads(self.ledger.get_meta(FAILS) or "[]")
               if now - datetime.fromisoformat(t) < timedelta(hours=1)] + [iso(now)] * n
        with self.ledger.tx() as db:
            self.ledger.set_meta(FAILS, json.dumps(got), db)

    def _maybe_roll_back(self, now: datetime) -> None:
        at = self.store.activated_at()
        if at is None or now - at > ROLLBACK_WINDOW:
            return
        fails = [t for t in json.loads(self.ledger.get_meta(FAILS) or "[]")
                 if now - datetime.fromisoformat(t) < timedelta(hours=1)]
        late = [h for h in self.store.open_health() if h.kind in ("write", "switch")
                and datetime.fromisoformat(h.due) <= now]
        if len(fails) >= ROLLBACK_FAILS:
            self.roll_back("several changes failed in its first day", now)
        elif late:
            self.roll_back("it couldn't keep a calendar in step in its first day", now)

    def roll_back(self, why: str, now: datetime) -> None:
        """Back to the old copiers: the mode moves first (so nothing in flight is sent), each block this
        made comes off only if it still says what this wrote (one he edited stays), and the old copiers
        start from a clean slate, so they make their blocks again."""
        self.store.set_mode(ROLLED_BACK)
        self._take_off()
        with self.ledger.tx() as db:
            # Only the old copiers' live rows go, so they make those blocks again. The rest (removed,
            # hands_off, cancelled, done, lost) say what he took off or edited by hand, and stay.
            db.execute("DELETE FROM family_copies WHERE state='live'")
            db.execute("DELETE FROM family_gmail WHERE state='live'")
            self.ledger.set_meta(ROLLED_BUILD, self.build_fn(), db)
            self.ledger.event("sync_rolled_back", {"why": why}, db=db)
        log.warning("sync: rolled back: %s", why)
        self.notify(f"The new calendar sync handed back to the old one: {why}. Nothing for you to do; "
                    "I'm fixing it.")

    def _take_off(self) -> None:
        """Each live block this owns comes off if it still says what this wrote; one he edited, or one
        already gone, is his now. A removal that doesn't land leaves its row live, retried next tick."""
        fence = self.store.fence()
        views = self._views()
        etags = {cal: {rid: r.etag for rid, r in self.store.source(cal).items()} for cal in CALENDARS}
        writers = self._writers()
        for cal in CALENDARS:
            owned = self.store.owned_in(cal, live_only=True)
            actual = self._actual(cal, views[cal], etags[cal], owned)
            writer = writers.get(cal)
            for row in owned.values():
                rid = row.ext_id if cal == PERSONAL else caldav.href_path(row.href or row.ext_id)
                block = actual.get(rid)
                if writer is None:
                    continue
                if block is None or block.theirs or not block.says(row.written_hash) or (
                        cal == FAMILY and caldav.added(views[cal].get(rid, ""))):
                    # Gone already, or edited by hand (a place or a note on a Family copy too): never touched again.
                    self.store.mark_gone(row.key)
                    continue
                got = writer.apply(Op(DELETE, cal, row.key, None, row, block.etag or row.etag), fence)
                if got.state == CONFLICT:
                    self.store.mark_gone(row.key)       # changed since it was read: his edit, kept


# -- settings ------------------------------------------------------------------------------------------

def _option(data_dir: str, name: str) -> str:
    import os
    try:
        with open(os.path.join(data_dir, "options.json"), encoding="utf-8") as f:
            value = json.load(f).get(name, "")
    except (OSError, ValueError, AttributeError):
        return ""
    return value.strip() if isinstance(value, str) else ""


def mode_from_options(data_dir: str) -> str:
    """The sync_mode option: "off" stops the sync (and hands back to the old copiers); anything else,
    "shadow" by default, lets it check itself and take over once its self-test passes."""
    return "off" if _option(data_dir, "sync_mode").lower() == "off" else "shadow"


def work_from_options(data_dir: str):
    return sync_plan.parse_work_hours(_option(data_dir, "work_hours") or "Mon-Fri 08:00-18:00")

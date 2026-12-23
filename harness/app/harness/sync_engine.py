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
import sqlite3
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from . import caldav, family_copy, render, sync_classes, sync_plan, sync_read
from .drive import HOME, LATER, NO_ADDRESS, FAILED, is_online
from .ledger import Ledger, LedgerBusy, iso
from .sync_model import (CALENDARS, CLS_KIDS, COPY, FAMILY, PERSONAL, RUN_OFF, SCHOOL_DROP, SCHOOL_PICK, SENDING,
                         Issue, Plan, Want, night)
from .sync_store import ACTIVE, CONNECTION, GONE, LIVE, OFF, OwnedRow, ROLLED_BACK, SHADOW, SyncStore
from .sync_write import (CONFLICT, CREATE, DELETE, NOT_REACHED, RECREATE, UPDATE, Block, CalDavWriter, GoogleWriter,
                         Op, caldav_block, google_block, hash_of, reconcile)

log = logging.getLogger("harness.sync")

# How often each calendar is asked whether anything changed (cheap: an unchanged answer is tiny).
PERSONAL_EVERY = timedelta(minutes=1)
FAMILY_EVERY = timedelta(minutes=2)
FAMILY_EVERY_NIGHT = timedelta(minutes=10)
NIGHT = (time(22, 0), time(6, 0))
FULL_AT = time(3, 0)                   # the nightly full read of both
PLAN_EVERY = timedelta(minutes=15)     # a plan at least this often, even with nothing read changing
BACK = timedelta(days=1)
AHEAD = timedelta(days=family_copy.AHEAD_DAYS)
# Health items' deadlines, per calendar: past them he gets one line (and one when it clears).
READ_DUE = {FAMILY: timedelta(minutes=15), PERSONAL: timedelta(minutes=45)}
WRITE_DUE = timedelta(hours=1)
BLIND_DUE = timedelta(hours=2)        # a calendar with an event tied to no blocks, before a health item
EMPTY_ASKED = 3                        # events asked for by id when a calendar reads as empty,
EMPTY_AGAIN = timedelta(minutes=3)     # and all of it asked again this long after
# Guards.
MAX_DELETES = 10                       # more removals than this in one cycle, and over a third of what it owns,
DELETE_SHARE = 1 / 3                   # wait for a full read to agree (a bad read can't empty a calendar)
LEGACY_MAX = 20                        # old blocks it would take off at the switch-over, at most
ROLLBACK_WINDOW = timedelta(hours=24)
ROLLBACK_FAILS = 3                     # failed or conflicting writes in an hour, in the first day: roll back
CYCLE = "cycle|any"                    # the health item for a cycle that raised
WORKING = "Calendar sync is working again."
ABOUT = "sync_about:"                  # + an outbox id: what its line is about, checked again as it goes (Outbox.stands)
SYNC, WATCH, QUIETLY = "sync", "watch", "quiet"     # who told him of a health item (SyncStore.told)
BEFORE = "before"                      # told through Cain by a version before 0.29.4 (ledger._rehome_sync_health)
BACK_LINE = "sync_back_line"           # {"oid", "gen"}: the newest "working again", and the outage it closes
GOING = timedelta(minutes=10)          # a sync line marked on its way (SENDING) longer than this was cut off
# Meta keys.
LAST_PLAN = "sync_last_plan"           # {"at", "hash", "same": how many plans in a row had it}
SHADOW_REPORT = "sync_shadow"          # what shadow mode would have done at its last plan
ROLLED_BUILD = "sync_rolled_build"     # the build that rolled back: a new build starts over in shadow
NIGHTLY = "sync_full_day"              # the local day the nightly full read last ran
FAILS = "sync_fails"                   # [iso times] of failed or conflicting writes in the first day
RUN_OFF_SAID = "sync_run_off_said"     # {message: when}: the school runs left off he was told about
TOLD_ON = "sync_told_on"               # the build whose activation he was told about


_OTHER = {PERSONAL: FAMILY, FAMILY: PERSONAL}


# A read that got no answer (sync_read's words for a lost connection): the outage a failed write can follow from.
UNREACHED = ("", "Google couldn't be read", "Family couldn't be read")


def _write_why(got) -> str:
    """A failed write's cause: CONNECTION when it got no answer (unknown, or no status at all); else what it was (a
    conflict, a refusal)."""
    return CONNECTION if got.state == "unknown" or got.why in NOT_REACHED else f"{got.state}: {got.why}"


def _now_utc(now: datetime) -> datetime:
    return now.astimezone(ZoneInfo("UTC"))


class SyncEngine:
    def __init__(self, ledger: Ledger, google, client, *, tz: str, address_fn, name_fn, home_fn, school_fn,
                 work_fn, option_fn, drives=None, places=None, notify=None, build_fn=lambda: "", alert=None):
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
        # Straight to him, not through Cain, in the caller's transaction (db): returns its outbox id, or None.
        self.alert = alert or (lambda text, db=None: self.notify(text))
        self.build_fn = build_fn
        self.proof = None                   # sync_proof.Proof, set by the caller
        self.known = lambda cal: False      # the input watch told him it can't be reached, set by the caller
        self._next: dict[str, datetime] = {}
        self._dirty = True
        self._busy = False
        self.last_plan: Plan | None = None
        self.last_sources: dict[str, object] = {}
        self._read_at: dict[str, datetime] = {}     # when each calendar was last read whole and clean
        self._failed: set[str] = set()              # calendars whose last read failed: nothing comes off there
        self._empty: dict[str, datetime] = {}       # calendars that read as empty, by id too: since when
        self._unread_said: frozenset = frozenset()  # (cal, resource, reason) last logged as unreadable
        self._blind_said: frozenset = frozenset()   # (cal, resource) unreadable and tied to no uid, last logged
        self._read_clean: set[str] = set()          # calendars read in full and stored since the last cycle, no failure after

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
        self.unsaid = None                  # why its failure couldn't be recorded: then the pass counts as failed
        try:
            self._tick(now)
        except Exception:
            log.exception("sync: cycle failed")
            try:
                self.ledger.set_meta("sync_failed_at", iso(now))     # a write even when its item is open already
                self._raise_once(Issue(CYCLE, "write", "Calendar sync stopped working; it keeps trying.",
                                       now + WRITE_DUE))
                self._health_lines(now)
            except Exception as e:
                log.exception("sync: its health couldn't be recorded")
                if not isinstance(e, LedgerBusy):
                    self.poke()             # each pass, until it can
                    self.unsaid = e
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
        read_any = self._reads(now)
        if self.proof is not None and self.proof.running():
            self._dirty = True
        last = self._last_plan_at()
        if not (read_any or self._dirty or last is None or not timedelta(0) <= now - last < PLAN_EVERY):
            self._health_lines(now)
            return
        if not all((self.store.cursor(c) and self.store.cursor(c).complete) for c in CALENDARS):
            self._health_lines(now)
            return
        self._dirty = False
        self._cycle(now)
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
        # Further off than any wait there is: the clock was set back.
        return at is None or now >= at or at - now > FAMILY_EVERY_NIGHT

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
            full = nightly or cur is None or not cur.complete or not (cur.token or cur.ctag) or cal in self._empty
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

    def _really_empty(self, cal: str, rids: list[str]) -> bool:
        """Some of the events it had, asked for by id: only a clear "gone" to each is a yes."""
        return all(self.google.really_gone(self.address_fn(), rid) if cal == PERSONAL
                   else self.client.fetch(rid)[0].kind == "gone"
                   for rid in rids[::max(1, len(rids) // EMPTY_ASKED)][:EMPTY_ASKED])

    def _take(self, cal: str, got: sync_read.Read, now: datetime) -> bool:
        key = f"read|{cal}"
        had = sorted(self.store.source(cal)) if got.complete and got.full and not got.upserts else []
        if had and not self._really_empty(cal, had):
            self._empty.pop(cal, None)
            got.complete, got.why = False, "it came back empty, though it had events"
        elif had:
            # A fault on their side could say both, so both are asked once more, some minutes on.
            since = min(self._empty.get(cal, now), now)
            self._empty[cal] = since
            if now - since < EMPTY_AGAIN:
                got.complete, got.why = False, "it came back empty, and is read once more to be sure"
        if not got.complete:
            name = "your Gmail calendar" if cal == PERSONAL else "the Family calendar"
            self._raise_once(Issue(key, "read", f"Calendar sync couldn't read {name}: "
                                                f"{got.why or 'no answer'}.", now + READ_DUE[cal]))
            self.store.note_why(key, CONNECTION if got.why in UNREACHED else got.why, now + READ_DUE[cal])
            self._failed.add(cal)
            self._read_clean.discard(cal)
            return False
        self._empty.pop(cal, None)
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
        family = sync_read.expand_family(views[FAMILY], start, end, self.tz,
                                         unreadable=unread[FAMILY], reasons=why[FAMILY])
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
        world = sync_plan.World(personal=planned, family=family, classes=classes,
                                exceptions=self.store.exceptions(), cfg=self._cfg(), now=now, kept=self._kept(),
                                held=held)
        plan = sync_plan.plan(world, drive=self._drive, place=self._place)
        plan.blind = frozenset(cal for cal in CALENDARS if unmapped[cal])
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

    def _cycle(self, now: datetime) -> None:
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
        failures = 0
        failed_on: dict[str, str] = {}               # calendar -> why its writes failed (_write_why)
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
            ops = reconcile(cal, wants, owned, actual, lambda row: self._may_delete(row, sources), held=plan.holds)
            if _OTHER[cal] in plan.blind:
                # An unreadable event on the other calendar that can't be tied to its blocks: nothing here
                # is sent this cycle (no create either: a block made under a new key would sit beside the
                # old one it can't take off), as for an incomplete read.
                ops = [o for o in ops if o.kind not in (CREATE, RECREATE, UPDATE, DELETE)]
            ops = self._guard_deletes(cal, ops, owned, now)
            writer = writers.get(cal)
            if writer is None:
                continue
            for op in ops:
                got = writer.apply(op, fence)
                if got.state in ("failed", "conflict", "unknown"):
                    failures += 1
                    why = _write_why(got)
                    if failed_on.get(cal, CONNECTION) == CONNECTION:
                        failed_on[cal] = why            # one with a cause of its own makes the calendar's its own
                    log.warning("sync: %s %s on %s: %s", op.kind, op.want.role if op.want else "", cal, got.why)
                if op.kind in (CREATE, RECREATE, UPDATE, DELETE):
                    self.ledger.event("sync_write", {"cal": cal, "op": op.kind, "state": got.state})
        # Each calendar's own, so a failure that follows from an outage he was told of is known by where it is.
        for cal in CALENDARS:
            if cal in failed_on:
                name = "your Gmail calendar" if cal == PERSONAL else "the Family calendar"
                self._raise_once(Issue(f"write|{cal}", "write", f"Calendar sync couldn't make some changes on "
                                                                f"{name}; it keeps trying.", now + WRITE_DUE))
                self.store.note_why(f"write|{cal}", failed_on[cal], now + WRITE_DUE)
            else:
                self.store.clear_health(f"write|{cal}")
        # Before 0.29.4, one for both: moved onto each calendar's own as the file is first opened (ledger), and one
        # an earlier version writes again is let go quietly, never as over.
        self.store.forget_health("write|any")
        if failures:
            self._count_fails(now, failures)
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
                out[rid] = Block(row.title, row.start, row.end, row.all_day, row.etag)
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
                block = caldav_block(raw, etags.get(rid, ""))
            if block is not None:
                out[rid] = block
        return out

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
                return bool(cur and cur.full_at and
                            timedelta(0) <= now - datetime.fromisoformat(cur.full_at) < timedelta(minutes=5))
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
        when that passes (raising it again each cycle would move the deadline on for ever)."""
        h = self.store.health(issue.key)
        if h is None or h.cleared_at:
            self.store.raise_health(issue)

    def _issues(self, plan: Plan, now: datetime) -> None:
        kinds = {"unplaced", "impossible", "unclassified", RUN_OFF}
        open_ = {h.key for h in self.store.open_health() if h.kind in kinds}
        for issue in plan.issues.values():
            self.store.raise_health(issue)
        for key in open_ - set(plan.issues):
            self.store.clear_health(key)

    def _night(self, now: datetime) -> bool:
        return night(now.astimezone(ZoneInfo(self.tz)).time())

    def said(self, cal: str) -> bool:
        """He was told this calendar can't be read, by the sync's own line, and it still can't."""
        try:
            h = self.store.health(f"read|{cal}") if self.store.mode() in (ACTIVE, SHADOW) else None
        except sqlite3.Error:
            return False                    # its fault never silences the input watch
        return bool(h and h.told_at and h.told_by == SYNC and not h.cleared_at)

    def _follows(self, h) -> bool:
        """A calendar's failed writes follow from an outage of that calendar he was told of only when both are the lost
        connection (their recorded why) and the writes began within it. One with a cause of its own (a conflict, a
        refusal), one that began before it, a cycle that failed, or one on the other calendar is its own."""
        cal = h.key.removeprefix("write|")
        if cal not in CALENDARS or h.why != CONNECTION:
            return False
        r = self.store.health(f"read|{cal}")
        return bool(r and r.told_at and not r.cleared_at and r.why == CONNECTION and
                    datetime.fromisoformat(r.first_at) <= datetime.fromisoformat(h.first_at))

    def _tell(self, h, db) -> None:
        """The sync's own line for a health item, and that it was told, in one transaction."""
        oid = self.alert(h.detail, db=db)
        if oid:
            self.ledger.set_meta(f"{ABOUT}{oid}", json.dumps({"keys": [h.key]}), db)
        # A line with no outbox row can't be followed to him: told so, but never one to earn "working again".
        self.store.told(h.key, db, by=SYNC if oid else QUIETLY, outbox=oid)

    def _health_lines(self, now: datetime) -> None:
        """Past its deadline, one line; one more when it clears. Planner issues (a place not known yet)
        aren't told here: Cain asks for places through the place book, and they clear on their own. The one
        planner issue he is told of is a school run left off (_run_off_lines). A calendar the input watch told him
        it can't reach is its; should the watch's input come back while the sync still can't read it, the sync
        tells him then. The outbox holds what would go in his night (Outbox._send)."""
        self._run_off_lines(now)
        if self._night(now):
            return
        # An outage first, so what follows from it is known in the same pass.
        for h in sorted(self.store.due_untold(now), key=lambda h: not h.key.startswith("read|")):
            if h.kind == RUN_OFF or h.key.startswith("write|") and self._follows(h):
                continue                    # a suppressed one stays untold: dropped if it clears with the outage
            with self.ledger.tx() as db:
                if h.key.startswith("read|") and self.known(h.key.removeprefix("read|")):
                    self.store.told(h.key, db, by=WATCH)
                elif h.kind in ("read", "write", "switch"):
                    self._tell(h, db)
                else:
                    self.store.told(h.key, db, by=QUIETLY)
        for h in self.store.open_health():
            if h.told_at and h.told_by == WATCH and not self.known(h.key.removeprefix("read|")):
                with self.ledger.tx() as db:
                    self._tell(h, db)       # the input watch's outage is over, and this one isn't
        self._back()

    @staticmethod
    def _by_line(h) -> bool:
        """Told by a line of the sync's own, this version's or one before."""
        return bool(h.told_at) and h.told_by in (SYNC, BEFORE) and h.kind in ("read", "write")

    def _going(self, oid, db) -> bool:
        """A sync line on its way to him right now (Outbox._sync_now marks it): it may land or not, so nothing that
        hangs on it is decided until it has."""
        got = db.execute("SELECT value FROM meta WHERE key=?", (f"{SENDING}{oid}",)).fetchone() if oid else None
        try:
            return bool(got) and self.ledger.now() - datetime.fromisoformat(got[0]) < GOING
        except (TypeError, ValueError):
            return False

    def _line(self, h, db) -> str:
        """Where the sync's own line for h stands: "sent" (delivered; one told before 0.29.4 counts so), "going" (on
        its way now), "waiting" (queued or held), or "lost" (dead, dropped, or none was queued)."""
        if h.told_by == BEFORE:
            return "sent"
        r = db.execute("SELECT state FROM outbox WHERE id=?", (h.told_outbox,)).fetchone() if h.told_outbox else None
        if r is None or r[0] not in ("sent", "queued", "held"):
            return "lost"
        if r[0] == "sent":
            return "sent"
        return "going" if self._going(h.told_outbox, db) else "waiting"

    def _back_line(self, db) -> dict:
        got = db.execute("SELECT value FROM meta WHERE key=?", (BACK_LINE,)).fetchone()
        try:
            out = json.loads(got[0]) if got else {}
        except ValueError:
            out = {}
        return out if isinstance(out, dict) else {}

    def _back(self) -> None:
        """One "working again", once every problem the sync's own lines told him of is over, and only for a line that
        reached him: one whose line died (the outbox's delivery-failure path tells of that) or was still waiting to
        go (it is taken back) is let go quietly, as is one told by the input watch or said nowhere. While a line it
        hangs on is on its way, nothing is decided: the problem's line and its "working again" go both or neither.
        One "working again" waits at a time: a newer one takes the place of one still waiting, in one write."""
        cleared = self.store.cleared_told()
        if not cleared:
            return
        still = any(self._by_line(h) for h in self.store.open_health())
        with self.ledger.tx() as db:
            lines = {h.key: self._line(h, db) for h in cleared if self._by_line(h)}
            back = self._back_line(db)
            if "going" in lines.values() or self._going(back.get("oid"), db):
                return                      # the next pass, once it has gone or come back
            mine = []
            for h in cleared:
                how = lines.get(h.key)
                if how == "sent":
                    mine.append(h)
                    continue
                if how == "waiting":
                    self._take_back(h, db)
                self.store.forget_health(h.key, db)
            if mine and not still:
                gen = int(back.get("gen") or 0) + 1
                if back.get("oid"):
                    db.execute("UPDATE outbox SET state='dead', last_error=? WHERE id=? AND state IN ('queued', 'held')",
                               ("a newer one took its place", back["oid"]))
                oid = self.alert(WORKING, db=db)
                if oid:
                    self.ledger.set_meta(f"{ABOUT}{oid}", json.dumps({"back": True, "gen": gen}), db)
                    self.ledger.set_meta(BACK_LINE, json.dumps({"oid": oid, "gen": gen}), db)
                for h in mine:
                    self.store.forget_health(h.key, db)

    def _take_back(self, h, db) -> bool:
        """Its line, if it hasn't gone yet and isn't on its way: then it never goes. True when it was taken back."""
        if not h.told_outbox or self._going(h.told_outbox, db):
            return False
        cur = db.execute("UPDATE outbox SET state='dead', last_error=? WHERE id=? AND state IN ('queued', 'held')",
                         ("over before it went", h.told_outbox))
        return cur.rowcount > 0

    def stands(self, about: dict, oid: int, db) -> bool:
        """At its sending (Outbox.stands): what a line of the sync's says is still so. A problem's line whose problem
        is over is let go with it, quietly; "working again" goes while nothing it told him of is broken, and only the
        newest (BACK_LINE)."""
        if about.get("back"):
            if "gen" in about and self._back_line(db).get("gen") != about["gen"]:
                return False
            return not any(self._by_line(h) for h in self.store.open_health())
        keys = [k for k in about.get("keys", []) if isinstance(k, str)]
        rows = [self.store.health(k) for k in keys]
        if any(h is not None and not h.cleared_at for h in rows):
            return True
        for h in rows:
            if h is not None and h.told_outbox == oid:
                self.store.forget_health(h.key, db)
        return False

    def _run_off_lines(self, now: datetime) -> None:
        """School runs left off because he can't do both (sync_plan._one_run_at_a_time): one message for all that
        are new. Only while this keeps his calendar (in shadow nothing is on it yet). Each is said once in its
        words, kept for 30 days, so one that clears and comes back (a drive time that failed to look up, a
        restart) isn't said again, and one whose times changed is."""
        if self.store.mode() != ACTIVE:
            return
        new = [h for h in self.store.due_untold(now) if h.kind == RUN_OFF]
        if not new:
            return
        said = {text: at for text, at in self._meta(RUN_OFF_SAID).items()
                if now - datetime.fromisoformat(at) < timedelta(days=30)}
        texts = [h.detail for h in new if h.detail not in said]
        if texts:
            # Titles come from a shared calendar: made safe as everywhere else he sees one.
            self.notify("\n\n".join(render.family_text(render.defang(render.no_dashes(t))) for t in texts))
        said.update({t: iso(now) for t in texts})
        with self.ledger.tx() as db:
            self.ledger.set_meta(RUN_OFF_SAID, json.dumps(said), db)
            for h in new:
                self.store.told(h.key, db=db)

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
        held = self.store.health("switch|legacy")
        self.store.clear_health("switch|legacy")
        with self.ledger.tx() as db:
            for row in adopted + legacy:
                self.store.upsert_owned(row, db=db)
            self.ledger.event("sync_activated", {"adopted": len(adopted), "legacy": len(legacy)}, db=db)
        self.store.set_mode(ACTIVE)
        self._dirty = True
        log.info("sync: active; %d old blocks kept as they are, %d to come off", len(adopted), len(legacy))
        was_told = held is not None and held.told_at
        if was_told or self.ledger.get_meta(TOLD_ON) != self.build_fn():
            with self.ledger.tx() as db:
                self.ledger.set_meta(TOLD_ON, self.build_fn(), db)
            (self.alert if was_told and not self._night(now) else self.notify)(
                "The new calendar sync is on. Changes on either calendar now follow within a few minutes.")

    def _adoption(self, plan: Plan) -> tuple[list[OwnedRow], list[OwnedRow]]:
        """The old copiers' blocks, as their tables list them and a read still finds them: each that
        matches a want (same calendar, title and times) becomes that want's, kept where it is; each other
        one comes off. Blocks in neither table (his own, a requested add) are never touched."""
        views = self._views()
        etags = {cal: {rid: r.etag for rid, r in self.store.source(cal).items()} for cal in CALENDARS}
        owned = {r.ext_id for c in CALENDARS for r in self.store.owned_in(c, live_only=True).values()}
        free = {k: w for k, w in plan.wants.items() if self.store.owned(k) is None or not self.store.owned(k).live}
        by_shape: dict[tuple, str] = {}
        for k, w in free.items():
            by_shape.setdefault((w.cal, hash_of(w.title, w.start, w.end, w.all_day)), k)
        now = iso(self.ledger.now())
        adopted, legacy = [], []
        # The old copier records href "" for each copy it makes itself (hand=0): it put it at its uid's
        # href (put_copy). One it found on Family (hand=1) carries the href it was found at.
        old = []
        for r in self.ledger.db.execute("SELECT uid, href, hand FROM family_copies WHERE state='live'"):
            href = r["href"] or (self.client.href_for(r["uid"]) if r["uid"] else "")
            if href:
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
            h = block.content_hash()
            key = by_shape.pop((cal, h), None)
            etag = block.etag or etags[cal].get(rid, "")
            if key is not None:
                w = plan.wants[key]
                adopted.append(OwnedRow(key, cal, rid, href if cal == FAMILY else "", etag, 0, w.role, w.title,
                                        w.start, w.end, w.all_day, w.source, w.day, LIVE, now, h))
            else:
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
        # At night through Cain: the old one goes on.
        (self.notify if self._night(now) else self.alert)(
            f"The new calendar sync handed back to the old one: {why}. The old one takes over from here.")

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
                if block is None or block.content_hash() != row.written_hash:
                    self.store.mark_gone(row.key)       # gone already, or his edit: his now, never touched again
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

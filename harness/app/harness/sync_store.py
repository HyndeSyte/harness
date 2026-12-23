"""The one sync's tables in the ledger (ONESYNC.md "Store").

What the readers last saw (the source view and the cursors), the blocks the sync owns, the write
journal, the exceptions he made by deleting one of our Personal blocks, the health items, and the
mode with its fence. Every write goes through Ledger.tx(); a caller already inside one passes its
connection as `db` and the write joins it.

Nothing here reads a calendar. Times are kept as ISO text: a datetime with its offset, a date as
YYYY-MM-DD.
"""
from __future__ import annotations

import json
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import date, datetime
from typing import Iterable

from .ledger import Ledger, iso

# Owned row states.
LIVE = "live"
GONE = "gone"

# Journal ops and states.
CREATE = "create"
UPDATE = "update"
DELETE = "delete"
PLANNED = "planned"
SENT = "sent"
CONFIRMED = "confirmed"
READBACK = "readback"
FAILED = "failed"
UNKNOWN = "unknown"
# Not settled yet: a planned or sent row may have landed, and an unknown one is a sent row whose
# answer said nothing. A confirmed one landed but wasn't read back yet (a crash between the 2xx and
# the read back leaves it so). Each is read by its exact id before anything for its key is tried
# again, never written again.
UNRESOLVED = (PLANNED, SENT, UNKNOWN, CONFIRMED)
CONNECTION = "connection"           # a health item's why: no answer, the connection lost

# Modes and meta keys.
OFF = "off"
SHADOW = "shadow"
ACTIVE = "active"
ROLLED_BACK = "rolled_back"
MODES = (OFF, SHADOW, ACTIVE, ROLLED_BACK)
MODE = "sync_mode"
FENCE = "sync_fence"
PROOF = "sync_proof"
ACTIVATED_AT = "sync_activated_at"
BLIND_SINCE = "sync_blind_since|"   # + calendar: since when it has had an event tied to no uid (ISO); "" when clean


def when_text(v: datetime | date) -> str:
    return v.isoformat()


def when_of(text: str) -> datetime | date:
    """A kept time back: a datetime when it has a time, else a date."""
    return datetime.fromisoformat(text) if "T" in text else date.fromisoformat(text)


@dataclass(frozen=True)
class SourceRow:
    rid: str
    etag: str
    raw: str
    seen_at: str


@dataclass(frozen=True)
class Cursor:
    cal: str
    token: str = ""
    ctag: str = ""
    full_at: str = ""
    complete: bool = False


@dataclass(frozen=True)
class OwnedRow:
    """One block the sync made and keeps. ext_id is the id the reader reports for it: the Google
    event id, or the CalDAV href (href says the same for CalDAV, "" for Google)."""
    key: str
    cal: str
    ext_id: str
    href: str
    etag: str
    gen: int
    role: str
    title: str
    start: datetime | date
    end: datetime | date
    all_day: bool
    source: str
    day: str
    state: str
    written_at: str
    written_hash: str

    @property
    def live(self) -> bool:
        return self.state == LIVE


@dataclass(frozen=True)
class JournalRow:
    id: int
    key: str
    cal: str
    op: str
    ext_id: str
    gen: int
    state: str
    before: dict | None
    after: dict | None
    at: str
    fence: int
    why: str


@dataclass(frozen=True)
class HealthRow:
    key: str
    kind: str
    detail: str
    first_at: str
    due: str
    told_at: str | None
    cleared_at: str | None
    told_by: str = "sync"
    told_outbox: int | None = None
    why: str = ""                   # why it failed: CONNECTION (no answer), or what was refused


def _owned(r) -> OwnedRow:
    return OwnedRow(key=r["key"], cal=r["cal"], ext_id=r["ext_id"], href=r["href"], etag=r["etag"],
                    gen=int(r["gen"]), role=r["role"], title=r["title"], start=when_of(r["start"]),
                    end=when_of(r["end"]), all_day=bool(r["all_day"]), source=r["source"], day=r["day"],
                    state=r["state"], written_at=r["written_at"], written_hash=r["written_hash"])


def _json(text: str) -> dict | None:
    if not text:
        return None
    try:
        got = json.loads(text)
    except ValueError:
        return None
    return got if isinstance(got, dict) else None


def _journal(r) -> JournalRow:
    return JournalRow(id=int(r["id"]), key=r["key"], cal=r["cal"], op=r["op"], ext_id=r["ext_id"],
                      gen=int(r["gen"]), state=r["state"], before=_json(r["before"]), after=_json(r["after"]),
                      at=r["at"], fence=int(r["fence"]), why=r["why"])


def _health(r) -> HealthRow:
    return HealthRow(key=r["key"], kind=r["kind"], detail=r["detail"], first_at=r["first_at"], due=r["due"],
                     told_at=r["told_at"], cleared_at=r["cleared_at"], told_by=r["told_by"],
                     told_outbox=r["told_outbox"], why=r["why"])


class SyncStore:
    def __init__(self, ledger: Ledger):
        self.ledger = ledger

    @property
    def db(self):
        return self.ledger.db

    @contextmanager
    def _w(self, db=None):
        """A write: in the caller's transaction when it passes one, else in one of its own."""
        if db is not None:
            yield db
        else:
            with self.ledger.tx() as conn:
                yield conn

    def _now(self) -> str:
        return iso(self.ledger.now())

    # -- the source view ------------------------------------------------------------------
    def source(self, cal: str) -> dict[str, SourceRow]:
        return {r["rid"]: SourceRow(r["rid"], r["etag"], r["raw"], r["seen_at"]) for r in self.db.execute(
            "SELECT rid, etag, raw, seen_at FROM sync_source WHERE cal=? ORDER BY rid", (cal,))}

    def put_source(self, cal: str, rid: str, raw: str, etag: str = "", db=None) -> None:
        with self._w(db) as conn:
            conn.execute("INSERT INTO sync_source(cal, rid, etag, raw, seen_at) VALUES(?, ?, ?, ?, ?)"
                         " ON CONFLICT(cal, rid) DO UPDATE SET etag=excluded.etag, raw=excluded.raw,"
                         " seen_at=excluded.seen_at", (cal, rid, etag or "", raw, self._now()))

    def remove_source(self, cal: str, rid: str, db=None) -> None:
        with self._w(db) as conn:
            conn.execute("DELETE FROM sync_source WHERE cal=? AND rid=?", (cal, rid))

    def replace_source(self, cal: str, rows: Iterable[tuple[str, str, str]], db=None) -> None:
        """A full read: the view becomes exactly these (rid, raw, etag) rows."""
        with self._w(db) as conn:
            conn.execute("DELETE FROM sync_source WHERE cal=?", (cal,))
            for rid, raw, etag in rows:
                self.put_source(cal, rid, raw, etag, db=conn)

    # -- cursors --------------------------------------------------------------------------
    def cursor(self, cal: str) -> Cursor | None:
        r = self.db.execute("SELECT * FROM sync_cursor WHERE cal=?", (cal,)).fetchone()
        if r is None:
            return None
        return Cursor(r["cal"], r["token"], r["ctag"], r["full_at"], bool(r["complete"]))

    def set_cursor(self, cal: str, *, token: str | None = None, ctag: str | None = None,
                   full_at: str | None = None, complete: bool | None = None, db=None) -> None:
        """Only the fields given change."""
        with self._w(db) as conn:
            conn.execute("INSERT OR IGNORE INTO sync_cursor(cal) VALUES(?)", (cal,))
            for name, value in (("token", token), ("ctag", ctag), ("full_at", full_at)):
                if value is not None:
                    conn.execute(f"UPDATE sync_cursor SET {name}=? WHERE cal=?", (value, cal))
            if complete is not None:
                conn.execute("UPDATE sync_cursor SET complete=? WHERE cal=?", (int(complete), cal))

    # -- owned blocks ---------------------------------------------------------------------
    def owned(self, key: str) -> OwnedRow | None:
        r = self.db.execute("SELECT * FROM sync_owned WHERE key=?", (key,)).fetchone()
        return _owned(r) if r else None

    def owned_by_ext(self, ext_id: str) -> OwnedRow | None:
        r = self.db.execute("SELECT * FROM sync_owned WHERE ext_id=? ORDER BY key LIMIT 1", (ext_id,)).fetchone()
        return _owned(r) if r else None

    def owned_in(self, cal: str, *, live_only: bool = False) -> dict[str, OwnedRow]:
        sql = "SELECT * FROM sync_owned WHERE cal=?" + (" AND state='live'" if live_only else "") + " ORDER BY key"
        return {r["key"]: _owned(r) for r in self.db.execute(sql, (cal,))}

    def upsert_owned(self, row: OwnedRow, db=None) -> None:
        values = (row.key, row.cal, row.ext_id, row.href, row.etag or "", int(row.gen), row.role, row.title,
                  when_text(row.start), when_text(row.end), int(row.all_day), row.source, row.day, row.state,
                  row.written_at or self._now(), row.written_hash)
        with self._w(db) as conn:
            conn.execute("INSERT INTO sync_owned(key, cal, ext_id, href, etag, gen, role, title, start, end, all_day,"
                         " source, day, state, written_at, written_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
                         " ON CONFLICT(key) DO UPDATE SET cal=excluded.cal, ext_id=excluded.ext_id,"
                         " href=excluded.href, etag=excluded.etag, gen=excluded.gen, role=excluded.role,"
                         " title=excluded.title, start=excluded.start, end=excluded.end,"
                         " all_day=excluded.all_day, source=excluded.source, day=excluded.day,"
                         " state=excluded.state, written_at=excluded.written_at,"
                         " written_hash=excluded.written_hash", values)

    def mark_gone(self, key: str, db=None) -> None:
        with self._w(db) as conn:
            conn.execute("UPDATE sync_owned SET state=? WHERE key=?", (GONE, key))

    def mark_gone_by_ext(self, ext_id: str, db=None) -> None:
        with self._w(db) as conn:
            conn.execute("UPDATE sync_owned SET state=? WHERE ext_id=?", (GONE, ext_id))

    def set_owned_etag(self, key: str, etag: str, db=None) -> None:
        with self._w(db) as conn:
            conn.execute("UPDATE sync_owned SET etag=? WHERE key=?", (etag or "", key))

    # -- the write journal ----------------------------------------------------------------
    def plan(self, key: str, cal: str, op: str, ext_id: str, gen: int, before: dict | None, after: dict | None,
             fence: int) -> int:
        """The row a write starts with, committed before anything is sent. Its id."""
        with self.ledger.tx() as conn:
            cur = conn.execute(
                "INSERT INTO sync_journal(key, cal, op, ext_id, gen, state, before, after, at, fence)"
                " VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (key, cal, op, ext_id, int(gen), PLANNED, json.dumps(before, sort_keys=True) if before else "",
                 json.dumps(after, sort_keys=True) if after else "", self._now(), int(fence)))
            return int(cur.lastrowid)

    def mark_sent(self, jid: int, fence: int) -> bool:
        """Marks a planned row sent, only while the fence is still the one its cycle started with and
        the row was planned under that same fence, in the same transaction. False (and nothing marked)
        when the fence moved on, the row's own fence differs, or the row isn't planned: then nothing may
        be sent."""
        with self.ledger.tx() as conn:
            if self._fence(conn) != int(fence):
                return False
            cur = conn.execute("UPDATE sync_journal SET state=?, at=? WHERE id=? AND state=? AND fence=?",
                               (SENT, self._now(), jid, PLANNED, int(fence)))
            return cur.rowcount == 1

    def mark(self, jid: int, state: str, why: str = "", db=None) -> None:
        with self._w(db) as conn:
            conn.execute("UPDATE sync_journal SET state=?, why=?, at=? WHERE id=?", (state, why, self._now(), jid))

    def journal(self, jid: int) -> JournalRow | None:
        r = self.db.execute("SELECT * FROM sync_journal WHERE id=?", (jid,)).fetchone()
        return _journal(r) if r else None

    def journal_for(self, key: str) -> list[JournalRow]:
        return [_journal(r) for r in self.db.execute("SELECT * FROM sync_journal WHERE key=? ORDER BY id", (key,))]

    def unresolved(self, cal: str | None = None) -> list[JournalRow]:
        marks = ",".join("?" * len(UNRESOLVED))
        sql = f"SELECT * FROM sync_journal WHERE state IN ({marks})"
        args: tuple = UNRESOLVED
        if cal is not None:
            sql += " AND cal=?"
            args += (cal,)
        return [_journal(r) for r in self.db.execute(sql + " ORDER BY id", args)]

    # -- exceptions -----------------------------------------------------------------------
    def add_exception(self, role: str, day: str, source: str, why: str = "", db=None) -> None:
        with self._w(db) as conn:
            conn.execute("INSERT OR IGNORE INTO sync_exception(role, day, source, why, at) VALUES(?, ?, ?, ?, ?)",
                         (role, day, source, why, self._now()))

    def exceptions(self) -> frozenset[tuple[str, str, str]]:
        return frozenset((r["role"], r["day"], r["source"])
                         for r in self.db.execute("SELECT role, day, source FROM sync_exception"))

    # -- health items ---------------------------------------------------------------------
    def raise_health(self, issue, db=None) -> None:
        """An Issue, or anything with key, kind, detail and due (a datetime). One still open keeps its
        first time, whether he was told, and its earliest deadline: raising it again never moves the
        deadline later (else a problem raised each cycle would never come due). One raised again after
        it cleared starts over, unless he was told and his "working again" still waits: then it's open again, as
        told."""
        now = self._now()
        due = iso(issue.due) if isinstance(issue.due, datetime) else str(issue.due)
        with self._w(db) as conn:
            r = conn.execute("SELECT cleared_at, due, told_at FROM sync_health WHERE key=?", (issue.key,)).fetchone()
            if r is None or r["cleared_at"] and not (r["told_at"] and issue.kind in ("read", "write", "switch")):
                conn.execute("INSERT OR REPLACE INTO sync_health(key, kind, detail, first_at, due, told_at, cleared_at)"
                             " VALUES(?, ?, ?, ?, ?, NULL, NULL)", (issue.key, issue.kind, issue.detail, now, due))
            else:
                conn.execute("UPDATE sync_health SET kind=?, detail=?, due=?, cleared_at=NULL WHERE key=?", (
                    issue.kind, issue.detail, due if r["cleared_at"] else _earlier(r["due"], due), issue.key))

    def note_why(self, key: str, why: str, due: datetime, db=None) -> None:
        """Why an open item failed this time. A failure with a cause of its own, on an item so far only the lost
        connection, makes it its own from now: an untold one starts its clock and deadline over, so it is told for
        itself and never folded into the outage (SyncEngine._follows). Once its own, it stays so while open."""
        now = self._now()
        with self._w(db) as conn:
            r = conn.execute("SELECT why, told_at FROM sync_health WHERE key=? AND cleared_at IS NULL",
                             (key,)).fetchone()
            if r is None or r["why"] == why or r["why"] and r["why"] != CONNECTION:
                return
            if r["why"] == CONNECTION and r["told_at"] is None:
                conn.execute("UPDATE sync_health SET why=?, first_at=?, due=? WHERE key=?", (why, now, iso(due), key))
            else:
                conn.execute("UPDATE sync_health SET why=? WHERE key=?", (why, key))

    def clear_health(self, key: str, db=None) -> None:
        """Cleared. One he was never told about is just dropped; one he was told about waits for its
        line saying it cleared (cleared_told), then forget."""
        now = self._now()
        with self._w(db) as conn:
            conn.execute("DELETE FROM sync_health WHERE key=? AND told_at IS NULL", (key,))
            conn.execute("UPDATE sync_health SET cleared_at=? WHERE key=? AND cleared_at IS NULL", (now, key))

    def health(self, key: str) -> HealthRow | None:
        r = self.db.execute("SELECT * FROM sync_health WHERE key=?", (key,)).fetchone()
        return _health(r) if r else None

    def open_health(self) -> list[HealthRow]:
        return [_health(r) for r in self.db.execute(
            "SELECT * FROM sync_health WHERE cleared_at IS NULL ORDER BY due, key")]

    def due_untold(self, now: datetime) -> list[HealthRow]:
        """Open, past due, and not told yet."""
        return [h for h in self.open_health() if h.told_at is None and datetime.fromisoformat(h.due) <= now]

    def told(self, key: str, db=None, *, by: str = "sync", outbox: int | None = None) -> None:
        """Told: by the sync's own line (its outbox row), by the input watch, or said nowhere ("quiet")."""
        with self._w(db) as conn:
            conn.execute("UPDATE sync_health SET told_at=?, told_by=?, told_outbox=? WHERE key=?",
                         (self._now(), by, outbox, key))

    def cleared_told(self) -> list[HealthRow]:
        """Told while open, cleared since: each owes him one line saying so."""
        return [_health(r) for r in self.db.execute(
            "SELECT * FROM sync_health WHERE cleared_at IS NOT NULL AND told_at IS NOT NULL ORDER BY key")]

    def forget_health(self, key: str, db=None) -> None:
        with self._w(db) as conn:
            conn.execute("DELETE FROM sync_health WHERE key=?", (key,))

    # -- mode, fence, proof ---------------------------------------------------------------
    def mode(self) -> str:
        got = self.ledger.get_meta(MODE)
        return got if got in MODES else OFF

    @staticmethod
    def _fence(conn) -> int:
        r = conn.execute("SELECT value FROM meta WHERE key=?", (FENCE,)).fetchone()
        try:
            return int(r["value"]) if r else 0
        except (TypeError, ValueError):
            return 0

    def fence(self) -> int:
        return self._fence(self.db)

    def set_mode(self, mode: str, db=None) -> int:
        """A new mode moves the fence on, so a cycle that started under the old one sends nothing more.
        The new fence."""
        if mode not in MODES:
            raise ValueError(f"not a sync mode: {mode}")
        with self._w(db) as conn:
            fence = self._fence(conn) + 1
            self.ledger.set_meta(MODE, mode, conn)
            self.ledger.set_meta(FENCE, str(fence), conn)
            if mode == ACTIVE:
                self.ledger.set_meta(ACTIVATED_AT, self._now(), conn)
            return fence

    def activated_at(self) -> datetime | None:
        got = self.ledger.get_meta(ACTIVATED_AT)
        return datetime.fromisoformat(got) if got else None

    def blind_since(self, cal: str) -> datetime | None:
        """Since when this calendar has had an unreadable event tied to no uid, kept across restarts."""
        got = self.ledger.get_meta(BLIND_SINCE + cal)
        try:
            return datetime.fromisoformat(got) if got else None
        except ValueError:
            return None

    def set_blind_since(self, cal: str, when: datetime | None, db=None) -> None:
        with self._w(db) as conn:
            self.ledger.set_meta(BLIND_SINCE + cal, iso(when) if when else "", conn)

    def proof(self) -> dict | None:
        return _json(self.ledger.get_meta(PROOF) or "")

    def set_proof(self, result: dict, db=None) -> None:
        with self._w(db) as conn:
            self.ledger.set_meta(PROOF, json.dumps(result, sort_keys=True), conn)


def _earlier(kept: str, new: str) -> str:
    """The earlier of two deadlines as kept (ISO text); the kept one when either can't be read."""
    try:
        return new if datetime.fromisoformat(new) < datetime.fromisoformat(kept) else kept
    except (TypeError, ValueError):
        return kept or new


def owned_dict(row: OwnedRow) -> dict:
    """An owned row as plain JSON values, for the journal's before."""
    out = asdict(row)
    out["start"], out["end"] = when_text(row.start), when_text(row.end)
    return out

"""Types shared by the one sync (ONESYNC.md): what was read, what should exist, what needs attention.

Pure data. Nothing here reads a calendar, the ledger or the clock."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime

from . import ical

PERSONAL = "personal"
FAMILY = "family"
CALENDARS = (PERSONAL, FAMILY)

# Roles of the blocks the sync makes.
COPY = "copy"
TRIP = "trip"
KIDS = "kids"
ATTEND = "attend"
SCHOOL_DROP = "school_drop"
SCHOOL_PICK = "school_pick"
DRIVE_THERE = "drive_there"
DRIVE_BACK = "drive_back"
MAYBE = "maybe"
RUNS = (SCHOOL_DROP, SCHOOL_PICK)
FOR_EVENT = (ATTEND, KIDS, MAYBE)      # over a Family event itself, so named for it
ROLES = (COPY, TRIP, KIDS, ATTEND, SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK, MAYBE)

# Classes of Family events (from the stored meaning judgments in this release).
CLS_KIDS = "kids"
CLS_ATTEND = "attend"
CLS_SCHOOL = "school"
CLS_NONE = "none"
CLS_UNKNOWN = ""

# Issue kinds.
UNPLACED = "unplaced"
IMPOSSIBLE = "impossible"
UNCLASSIFIED = "unclassified"
RUN_OFF = "run_off"               # a school run left off for another one: he is told, once


@dataclass(frozen=True)
class Src:
    """One source occurrence, as read."""
    cal: str
    uid: str
    inst: str
    start: datetime | date
    end: datetime | date
    all_day: bool
    title: str
    location: str = ""
    transparent: bool = False
    cancelled: bool = False
    organizer: str = ""
    partstat: str = ""
    ours: bool = False
    ext_id: str = ""
    calendar_name: str = ""          # the name family_copy.is_gmail reads (his address, for Personal)
    attendees: tuple[str, ...] = ()
    private: bool = False            # marked private or confidential, or found in his mail

    @property
    def key(self) -> str:
        return f"{self.cal}|{self.uid}|{self.inst}"

    def occurrence(self) -> ical.Occurrence:
        return ical.Occurrence(start=self.start, end=self.end, all_day=self.all_day, summary=self.title,
                               calendar=self.calendar_name or self.cal, transparent=self.transparent,
                               uid=self.uid, instance=self.inst, attendees=self.attendees,
                               location=self.location, organizer=self.organizer, partstat=self.partstat)


@dataclass(frozen=True)
class Want:
    """One block that should exist."""
    cal: str
    key: str
    role: str
    title: str
    start: datetime | date
    end: datetime | date
    all_day: bool
    source: str = ""
    day: str = ""
    # How it looks on Gmail. The defaults are how every block looked before these were kept.
    location: str = ""
    private: bool = True
    free: bool | None = None         # shown free (a "maybe"); the planner always sets it. None: old rows


@dataclass(frozen=True)
class Issue:
    """Something the planner couldn't settle, kept as a health item until it clears."""
    key: str
    kind: str
    detail: str
    due: datetime
    when: datetime | None = None    # the moment it is about (a left-off run's leave-by): what can't wait the night


@dataclass
class Plan:
    wants: dict[str, Want] = field(default_factory=dict)
    issues: dict[str, Issue] = field(default_factory=dict)
    # Sources a read couldn't place, as "cal|uid" (source_of): every block owned for one is kept as
    # it is, with no want, no move and no removal, until it reads again (0.28.1).
    held: frozenset[str] = frozenset()
    # Calendars with an unreadable resource that maps to no uid (sync_read.resolve_uids): its blocks
    # can't be told apart, so nothing is sent for owned blocks on the other calendar while it lasts.
    blind: frozenset[str] = frozenset()
    bare: frozenset[str] = frozenset()      # of `held`, those marked private: their blocks show no name
    # The days of his trips (rule 6), and the times he is away (UTC) that a kids block gives way to.
    trip_days: frozenset[date] = frozenset()
    away: tuple[tuple[datetime, datetime], ...] = ()

    def holds(self, source: str) -> bool:
        return bool(self.held) and source_of(source) in self.held


def want_key(role: str, source: str, leg: str = "") -> str:
    return f"{role}|{source}|{leg}"


def source_of(source: str) -> str:
    """A source key ("cal|uid|inst") without its day: "cal|uid"."""
    cal, _, rest = source.partition("|")
    uid = rest.rsplit("|", 1)[0] if "|" in rest else rest
    return f"{cal}|{uid}"

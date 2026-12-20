"""0.28.8: a seeded fuzz of the drive-block planner against 0.28.7's (tests/tools/sync_plan_0_28_7.py).

Days of two to four stops: appointments, some at one place back to back, a school day with its drop-off and
pickup, drive times that are short, long or not known, and things at home between the stops. On every day:
  * no run or drive block is empty;
  * no two blocks overlap and no block goes over a real event (an appointment he drives to, or something at
    home between two stops), but in a minute where 0.28.7's blocks did the same: 0.28.8 leaves its rule alone
    where he goes home with both blocks, or a drive isn't known, and those days are counted, not failed;
  * every minute he showed busy under 0.28.7 (his blocks, his appointments and what he has at home) he shows busy
    still, compared minute by minute, but for the minutes strictly between two things at home inside one gap
    between two stops the planner kept (where he is at home, now left free). A school run that stays a stop
    splits the gap: the minutes around it are not exempt.
Every day that differs from 0.28.7 any other way fails the test, and is listed. Seeded and bounded: fast in CI."""
from __future__ import annotations

import importlib.util
import random
import sys
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from harness.sync_model import DRIVE_BACK, DRIVE_THERE, FAMILY, PERSONAL, SCHOOL_DROP, SCHOOL_PICK, Src
from harness import sync_plan as new_plan
from harness.sync_plan import Cfg

_spec = importlib.util.spec_from_file_location("sync_plan_0_28_7",
                                               Path(__file__).parent / "tools" / "sync_plan_0_28_7.py")
old = sys.modules.setdefault("sync_plan_0_28_7", importlib.util.module_from_spec(_spec))
if not hasattr(old, "plan"):
    _spec.loader.exec_module(old)

TZ = "America/New_York"
Z = ZoneInfo(TZ)
UTC = timezone.utc
HOME = "10 Home St, Town, VA"
SCHOOL = "1 School St, Town, VA"
SPOTS = [f"{n} Spot Rd, Town, VA" for n in range(2, 6)]
CFG = Cfg(name="Dane", tz=TZ, home=HOME, work_days=frozenset(range(5)), work_start=time(8), work_end=time(17),
          school_place=SCHOOL)
NOW = datetime(2026, 12, 14, tzinfo=Z)          # a Monday: Wednesday's school runs are planned
DAY = datetime(2026, 12, 16, 7, tzinfo=Z)
BLOCKS = (SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK)
DAYS = 4000


def _drives(rng: random.Random) -> dict[frozenset, float | None]:
    places = [HOME, SCHOOL, *SPOTS]
    out: dict[frozenset, float | None] = {}
    for i, a in enumerate(places):
        for b in places[i + 1:]:
            roll = rng.random()
            out[frozenset({a, b})] = (None if roll < 0.08 else rng.choice([3, 5, 7, 8, 10, 12, 14, 15, 16, 20])
                                      if roll < 0.75 else rng.uniform(1, 40))
    return out


def _day(rng: random.Random):
    """One day: his appointments, a school day or none, and things at home between the stops."""
    personal: list[Src] = []
    family: list[Src] = []
    stops: list[tuple[datetime, datetime]] = []          # appointments and the school's two moments, in order
    t = DAY + timedelta(minutes=rng.randrange(0, 60))
    school_at = rng.randrange(0, 4) if rng.random() < 0.5 else None
    last = None
    for n in range(rng.randrange(2, 5)):
        t += timedelta(minutes=rng.choice([rng.randrange(0, 70), rng.randrange(10, 35), rng.randrange(0, 20)]))
        if n == school_at:
            end = t + timedelta(minutes=rng.choice([rng.randrange(5, 60), rng.randrange(60, 400)]))
            family.append(Src(FAMILY, f"s{n}", "", t, end, False, "School", SCHOOL, calendar_name="Family"))
            stops += [(t, t), (end, end)]
            last = SCHOOL
        else:
            where = last if last and rng.random() < 0.3 else rng.choice([SCHOOL, *SPOTS])
            end = t + timedelta(minutes=rng.randrange(10, 90))
            personal.append(Src(PERSONAL, f"a{n}", "", t, end, False, f"Visit {n}", where, calendar_name="me"))
            stops.append((t, end))
            last = where
        t = end
    home: list[list[tuple[datetime, datetime]]] = []    # by gap
    for (_, a), (b, _) in zip(stops, stops[1:]):
        gap = int((b - a).total_seconds() // 60)
        here: list[tuple[datetime, datetime]] = []
        while gap >= 2 and rng.random() < (0.4 if not here else 0.25):
            s = rng.randrange(0, gap - 1)
            e = rng.randrange(s + 1, gap + 1)
            here.append((a + timedelta(minutes=s), a + timedelta(minutes=e)))
        home.append(sorted(here))
    for i, (s, e) in enumerate(x for gap in home for x in gap):
        personal.append(Src(PERSONAL, f"h{i}", "", s, e, False, f"At home {i}", HOME, calendar_name="me"))
    return personal, family, home


def _plan(module, personal, family, drives):
    world = module.World(list(personal), list(family), {s.key: "school" for s in family}, frozenset(), CFG, NOW,
                         frozenset())
    return module.plan(world, drive=lambda a, b: drives.get(frozenset({a, b})), place=lambda x: x)


def _spans(p) -> list[tuple[datetime, datetime]]:
    return sorted((w.start, w.end) for w in p.wants.values() if w.cal == PERSONAL and w.role in BLOCKS)


def _utc(x: datetime) -> datetime:
    return x.astimezone(UTC)


def _marks(spans) -> set[datetime]:
    """The minutes the spans hold (every time here falls on a whole minute)."""
    out = set()
    for s, e in spans:
        t = s
        while t < e:
            out.add(t)
            t += timedelta(minutes=1)
    return out


def _over(spans, events) -> set[datetime]:
    """The minutes where two blocks overlap, or a block goes over an event."""
    seen: set[datetime] = set()
    bad: set[datetime] = set()
    for a in spans:
        mine = _marks([a])
        bad |= mine & seen
        seen |= mine
    return bad | (seen & _marks(events))


def _between_home(kept: list[list[tuple[datetime, datetime]]], at_home) -> set[datetime]:
    """The minutes strictly between two things at home inside one gap between two stops the planner kept (the
    stops _chain was given): he is at home, and 0.28.8 leaves them free. A school run that went to the other
    parent is no stop, so the things at home on either side of it are in one gap; one that stays splits it."""
    out: set[datetime] = set()
    for stops in kept:
        for (_, a), (b, _) in zip(stops, stops[1:]):
            inside = sorted((s, e) for s, e in at_home if s < b and e > a)
            edge = None
            for s, e in inside:
                if edge is not None and s > edge:
                    out |= _marks([(edge, s)])
                edge = e if edge is None else max(edge, e)
    return out


@pytest.mark.parametrize("seed", range(4))
def test_the_planner_against_0_28_7(seed, monkeypatch):
    rng = random.Random(8_288 + seed)
    wrong: list[str] = []
    counted = {"kept from 0.28.7": 0, "more busy": 0, "free between two things at home": 0, "same": 0}
    kept: list[list[tuple[datetime, datetime]]] = []
    chain = new_plan._chain

    def recording(stops, *args, **kw):
        kept.append([(s.start, s.end) for s in stops])
        return chain(stops, *args, **kw)

    monkeypatch.setattr(new_plan, "_chain", recording)
    for n in range(DAYS // 4):
        drives = _drives(rng)
        personal, family, home = _day(rng)
        kept.clear()
        new = _spans(_plan(new_plan, personal, family, drives))
        was = _spans(_plan(old, personal, family, drives))
        events = [(_utc(s.start), _utc(s.end)) for s in personal if s.location != HOME]
        at_home = [(_utc(s), _utc(e)) for gap in home for s, e in gap]
        what = (f"day {seed}.{n}: drives {sorted((sorted(k), v) for k, v in drives.items())}, "
                f"his {[(s.location, s.start.time(), s.end.time()) for s in personal]}, "
                f"school {[(s.start.time(), s.end.time()) for s in family]}, blocks then {was}, now {new}")
        if any(e <= s for s, e in new):
            wrong.append(f"an empty block, {what}")
        bad_new, bad_old = _over(new, events + at_home), _over(was, events + at_home)
        if not bad_new <= bad_old:
            wrong.append(f"blocks that overlap or go over an event at {sorted(bad_new - bad_old)[:3]}, {what}")
        counted["kept from 0.28.7"] += bool(bad_new)
        busy_new, busy_old = _marks(new + events + at_home), _marks(was + events + at_home)
        lost = busy_old - busy_new
        if lost:
            if lost - _between_home(kept, at_home):
                wrong.append(f"busy under 0.28.7, free now, at {sorted(lost)[:3]} ({len(lost)} minutes), {what}")
            counted["free between two things at home"] += 1
        elif busy_new != busy_old:
            counted["more busy"] += 1
        else:
            counted["same"] += 1
    print(seed, counted)
    assert not wrong, f"{len(wrong)} days:\n" + "\n".join(wrong[:15])

"""0.28.9: a seeded fuzz of the drive-block planner against main's (read from git at BASE, fetched if missing).

BASE is the installed release's commit, the one the Family replay is recorded from (family_replay.RELEASE_COMMIT),
so the two can't drift apart. If its planner can't be read the test fails: it never skips.

A day with no tight gap and nothing at home between two stops is planned exactly as main plans it. On any other
day: no block is empty or overlaps another or an event where main's didn't, and every minute busy under main is
busy still, but those strictly between two things at home in one gap between two kept stops (he is at home).
Something at home over a gap's edge (from before it, past it, or all day) sends him nowhere: review round 1, 2."""
from __future__ import annotations

import random
import subprocess
import sys
import types
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from harness import sync_plan as new
from harness.sync_model import DRIVE_BACK, DRIVE_THERE, FAMILY, PERSONAL, SCHOOL_DROP, SCHOOL_PICK, Src

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))

import family_replay  # noqa: E402

BASE = family_replay.RELEASE_COMMIT
ROOT = Path(__file__).resolve().parents[1]
TZ, UTC = "America/New_York", timezone.utc
Z = ZoneInfo(TZ)
HOME, SCHOOL = "10 Home St, Town, VA", "1 School St, Town, VA"
SPOTS = [f"{n} Spot Rd, Town, VA" for n in range(2, 6)]
CFG = new.Cfg(name="Dane", tz=TZ, home=HOME, work_days=frozenset(range(5)), work_start=time(8), work_end=time(17),
              school_place=SCHOOL)
NOW = datetime(2026, 12, 14, tzinfo=Z)          # a Monday: Wednesday's school runs are planned
DAY = datetime(2026, 12, 16, 7, tzinfo=Z)
BLOCKS = (SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK)


def _main_planner():
    def show():
        return subprocess.run(["git", "show", f"{BASE}:harness/app/harness/sync_plan.py"], cwd=ROOT,
                              capture_output=True, text=True, encoding="utf-8")
    got = show()
    if got.returncode:
        subprocess.run(["git", "fetch", "--quiet", "--depth=1", "--no-tags", "origin", BASE], cwd=ROOT,
                       capture_output=True)
        got = show()
    if got.returncode:
        pytest.fail(f"main's planner at {BASE} (the installed release) can't be read from git, nor fetched: "
                    f"{got.stderr.strip()}")
    mod = types.ModuleType("harness.sync_plan_main")
    mod.__package__ = "harness"                    # its own imports are relative
    sys.modules[mod.__name__] = mod
    exec(compile(got.stdout, "sync_plan_main.py", "exec"), mod.__dict__)
    return mod


def _spans(p):
    """The run and drive blocks, by the calendar each is written to."""
    by: dict[str, list] = {}
    for w in p.wants.values():
        if w.role in BLOCKS:
            by.setdefault(w.cal, []).append((w.start, w.end))
    return {cal: sorted(spans) for cal, spans in by.items()}


def _drives(rng):
    places = [HOME, SCHOOL, *SPOTS]
    return {frozenset({a, b}): None if (r := rng.random()) < 0.08 else
            rng.choice([3, 5, 7, 8, 10, 12, 14, 15, 16, 20]) if r < 0.75 else rng.uniform(1, 40)
            for i, a in enumerate(places) for b in places[i + 1:]}


def _day(rng):
    personal, family, stops = [], [], []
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
    home = []
    for (_, a), (b, _) in zip(stops, stops[1:]):
        gap = int((b - a).total_seconds() // 60)
        here = 0
        while gap >= 2 and rng.random() < (0.25 if here else 0.4):
            s = rng.randrange(0, gap - 1)
            home.append((a + timedelta(minutes=s), a + timedelta(minutes=rng.randrange(s + 1, gap + 1))))
            here += 1
        if rng.random() < 0.2:                     # one over the gap's edge: from before it, past it, or both
            edge = rng.choice(["before", "past", "both"])
            s = rng.randrange(0, gap + 1) if edge == "past" else -rng.randrange(1, 90)
            e = rng.randrange(1, gap + 2) if edge == "before" else gap + rng.randrange(1, 90)
            home.append((a + timedelta(minutes=s), a + timedelta(minutes=e)))
    if rng.random() < 0.1:                         # working from home all day
        home.append((DAY - timedelta(hours=1), DAY + timedelta(hours=10)))
    for i, (s, e) in enumerate(home):
        personal.append(Src(PERSONAL, f"h{i}", "", s, e, False, f"At home {i}", HOME, calendar_name="me"))
    return personal, family, [(s.astimezone(UTC), e.astimezone(UTC)) for s, e in home]


def _plan(module, personal, family, drives):
    world = module.World(list(personal), list(family), {s.key: "school" for s in family}, frozenset(), CFG, NOW,
                         frozenset())
    return module.plan(world, drive=lambda a, b: drives.get(frozenset({a, b})), place=lambda x: x)


def _marks(spans):
    out = set()
    for s, e in spans:
        while s < e:
            out.add(s)
            s += timedelta(minutes=1)
    return out


def _over(spans, events):
    seen, bad = set(), set()
    for a in spans:
        mine = _marks([a])
        bad |= mine & seen
        seen |= mine
    return bad | (seen & _marks(events))


def test_the_base_is_the_installed_release():
    """Review round 1, 6: the planner compared against is the installed release's, the replay fixture's commit."""
    import json
    assert BASE == family_replay.RELEASE_COMMIT
    assert json.loads(family_replay.FIXTURE.read_text(encoding="utf-8"))["recorded_from"]["commit"] == BASE
    assert _main_planner().__name__ == "harness.sync_plan_main"


def test_a_base_that_cant_be_read_fails_and_never_skips(monkeypatch):
    monkeypatch.setattr(sys.modules[__name__], "BASE", "0" * 40)
    with pytest.raises(pytest.fail.Exception, match="can't be read"):
        _main_planner()


@pytest.mark.parametrize("seed", range(4))
def test_the_planner_against_mains(seed, monkeypatch):
    old = _main_planner()
    rng = random.Random(8_289 + seed)
    kept: list[list] = []
    chain = new._chain

    def recording(stops, *args, **kw):
        kept.append([(s.start, s.end, s.place) for s in stops])
        return chain(stops, *args, **kw)

    monkeypatch.setattr(new, "_chain", recording)
    wrong, counted = [], {"same": 0, "rule applies": 0, "free at home": 0}
    for n in range(1000):
        drives = _drives(rng)
        personal, family, at_home = _day(rng)
        kept.clear()
        p_new, p_old = _plan(new, personal, family, drives), _plan(old, personal, family, drives)
        assert kept, "the planner no longer calls _chain through the module: this fuzz would see nothing"
        new_by, old_by = _spans(p_new), _spans(p_old)
        old_all = sorted(x for spans in old_by.values() for x in spans)
        what = f"day {seed}.{n}: {personal} {family} {drives}, blocks then {old_by}, now {new_by}"

        def drive(a, b):
            return drives.get(frozenset({a, b}))

        applies, free_ok, by_home = False, set(), []
        for stops in kept:
            for (_, a, pa), (b, _, pb) in zip(stops, stops[1:]):
                gap = (b - a).total_seconds() / 60
                inside = sorted((s, e) for s, e in at_home if a <= s < e <= b)     # wholly inside: by home
                hb, ho = drive(pa, HOME), drive(HOME, pb)
                tight = hb is not None and ho is not None and hb + ho <= gap < new._round(hb) + new._round(ho)
                applies |= bool(inside) or tight
                by_home += inside
                # Main's drive back, rounded up, can run past the next stop's start: that overrun isn't his drive.
                free_ok |= _marks([(b, e) for s, e in old_all if s == a and e > b])
                edge = None
                for s, e in inside:
                    if edge is not None and s > edge:
                        free_ok |= _marks([(edge, s)])
                    edge = e if edge is None else max(edge, e)
        if not applies:
            if (p_new.wants, p_new.issues) != (p_old.wants, p_old.issues):
                wrong.append(f"differs from main where the rule doesn't apply, {what}")
            counted["same"] += 1
            continue
        counted["rule applies"] += 1
        events = [(s.start.astimezone(UTC), s.end.astimezone(UTC)) for s in personal if s.location != HOME]
        freed = False
        for cal in sorted(set(new_by) | set(old_by)):              # every calendar a block is written to
            new_spans, old_spans = new_by.get(cal, []), old_by.get(cal, [])
            if any(e <= s for s, e in new_spans):
                wrong.append(f"an empty block on {cal}, {what}")
            # Something at home over a gap's edge is like no event: a block may go over it, as main's may.
            if not _over(new_spans, events + by_home) <= _over(old_spans, events + by_home):
                wrong.append(f"blocks on {cal} that overlap or go over an event, {what}")
            lost = _marks(old_spans + events + by_home) - _marks(new_spans + events + by_home)
            if lost - free_ok:
                wrong.append(f"busy on {cal} under main, free now at {sorted(lost - free_ok)[:3]}, {what}")
            freed |= bool(lost)
        counted["free at home"] += freed
    print(seed, counted)
    assert counted["same"] and counted["rule applies"]
    assert not wrong, f"{len(wrong)} days:\n" + "\n".join(wrong[:10])

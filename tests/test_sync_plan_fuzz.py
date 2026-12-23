"""0.28.9: a seeded fuzz of the drive-block planner against main's (read from git, mains_code.py).

Main's planner runs on main's own helpers. When harness/app/harness is exactly main's, every day is still held to the
rules below, but nothing was compared: the test then ends as a skip that says so, never a pass. If main's planner
can't be read the test fails.

A day none of the rules changed since then applies to is planned exactly as main plans it. On any day: no block is
empty, or overlaps another (on any calendar) or an event, and every minute busy under main is busy still, but those he
needs for no drive around something at home (_needed), and what main's drive ran over the stop beside it (_overrun).
Something at home over a gap's edge (from before it, past it, or all day) sends him nowhere: review round 1, 2."""
from __future__ import annotations

import dataclasses
import importlib
import math
import random
import sys
import types
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from harness import sync_plan as new
from harness.sync_model import DRIVE_BACK, DRIVE_THERE, FAMILY, PERSONAL, SCHOOL_DROP, SCHOOL_PICK, Src

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))

import mains_code  # noqa: E402

TZ, UTC = "America/New_York", timezone.utc
Z = ZoneInfo(TZ)
HOME, SCHOOL = "10 Home St, Town, VA", "1 School St, Town, VA"
SPOTS = [f"{n} Spot Rd, Town, VA" for n in range(2, 6)]
CFG = new.Cfg(name="Dane", tz=TZ, home=HOME, work_days=frozenset(range(5)), work_start=time(8), work_end=time(17),
              school_place=SCHOOL)
NOW = datetime(2026, 12, 14, tzinfo=Z)          # a Monday: Wednesday's school runs are planned
DAY = datetime(2026, 12, 16, 7, tzinfo=Z)
WAY_THERE = {"event": DRIVE_THERE, "drop": SCHOOL_DROP, "pick": SCHOOL_PICK}    # the block it is in, by the stop's kind
WAY_BACK = {**WAY_THERE, "event": DRIVE_BACK}
BLOCKS = (SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK)


def _main_planner(commit):
    """Main's planner, on main's own helpers: its whole package, apart from this branch's modules."""
    return importlib.import_module(mains_code.package(commit) + ".sync_plan")


def _mains():
    """(main's planner, its commit, ""), or when this code is exactly main's (this planner, "", why nothing is
    compared): the test then checks what it can and ends in that skip."""
    try:
        base = mains_code.baseline()
    except mains_code.Unchanged as same:
        return new, "", str(same)
    return _main_planner(base), base, ""


def _as(cls, item):
    """An input as another package's class of it: the fields that class has. Never for outputs: see _outputs."""
    return item if type(item) is cls else cls(**{f.name: getattr(item, f.name) for f in dataclasses.fields(cls)
                                                 if hasattr(item, f.name)})


def _outputs(p):
    """A plan's wants and issues in a form of no package's: each a plain dict of every field it has, so a field only
    one side has makes them differ (review round 2: no field is dropped)."""
    return {part: {k: dataclasses.asdict(v) for k, v in getattr(p, part).items()} for part in ("wants", "issues")}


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
    personal, family = ([_as(module.Src, s) for s in found] for found in (personal, family))
    world = module.World(personal, family, {s.key: "school" for s in family}, frozenset(), _as(module.Cfg, CFG), NOW,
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


def _outer(stops):
    """The stops he leaves for the next from: not one over before an earlier one is (a pickup during a visit)."""
    out = []
    for s in stops:
        if not out or s[1] >= out[-1][1]:
            out.append(s)
    return out


def _needed(stops, homes, drive):
    """For each gap between two _outer stops (start, end, place, kind), before the first and after the last: when he
    drives or is out, by the rules of ONESYNC.md (5) worked out apart from the planner; what he has at home wholly
    inside it; and whether a known drive can't be made in it, which must be said. A drive not known, or straight on
    that can't be made, has no block by rule and is left out."""
    def m(n):
        return timedelta(minutes=math.ceil(n))

    def short(minutes, a, b):
        return minutes is not None and a is not None and b is not None and (b - a).total_seconds() / 60 < minutes
    out, stops = [], _outer(stops)
    for prev, stop in zip([None, *stops], [*stops, None]):
        lo, hi = prev and prev[1], stop and stop[0]
        mine = sorted((s, e) for s, e in homes if (lo is None or lo <= s) and (hi is None or e <= hi))
        back = drive(prev[2], HOME) if prev else None
        there = drive(HOME, stop[2]) if stop else None
        legs = [(lo, lo + m(back))] if back is not None else []
        legs += [(hi - m(there), hi)] if there is not None else []
        late = short(back, lo, mine[0][0] if mine else hi) or short(there, max(e for _, e in mine) if mine else lo, hi)
        if prev and stop:
            gap, here = (hi - lo).total_seconds() / 60, prev[2] == stop[2]
            known = back is not None and there is not None
            on = 0 if here else drive(prev[2], stop[2])
            fits = on is not None and on <= gap
            no_home = gap < (back or 0) + (there or 0)
            if here and (not known or no_home):
                legs, late = [], known and bool(mine)                   # he stays there
            elif gap < 0 or known and no_home and not fits:
                legs, late = [], on is not None                         # no way on he can make, or known
            elif fits and not mine and (no_home or known and gap < new._round(back) + new._round(there)):
                legs, late = [(lo, hi)], False                          # straight on: out for all of it
        out.append((prev, stop, [(max(s, lo or s), min(e, hi or e)) for s, e in legs], mine, late))
    return out


def _overrun(wants, stops):
    """Minutes main's drive back ran on past the start of the next stop, or its drive there began before the last
    one's end: a rounding, or the other drive not known. Only that stop's own block, found by its role and source, on
    its own calendar; never a minute another block of main's rightly holds (a run's drive home, say)."""
    past, stops = {w.key: set() for w in wants}, _outer(stops)
    for prev, stop in zip(stops, stops[1:]):
        a, b = prev[1], stop[0]
        for w in wants if a <= b else ():
            if (w.role, w.source) == (WAY_BACK[prev[3]], prev[4]) and w.start <= a:
                past[w.key] |= _marks([(b, w.end)])
            if (w.role, w.source) == (WAY_THERE[stop[3]], stop[4]) and w.end >= b:
                past[w.key] |= _marks([(w.start, a)])
    out: dict[str, set] = {}
    for w in wants:
        out.setdefault(w.cal, set()).update(past[w.key])
    held = set().union(*(_marks([(w.start, w.end)]) - past[w.key] for w in wants))
    return {cal: found - held for cal, found in out.items() if found - held}


def test_the_overrun_excuse_never_holds_a_runs_drive_home():
    """Reviews of 0.28.9: a drive back past a drop-off excuses its own minutes only, not the run's drive home."""
    def block(role, source, start, end):
        return new.Want(PERSONAL, new.want_key(role, source), role, "", at(start), at(end), False, source, "")

    def at(minute):
        return DAY.astimezone(UTC) + timedelta(minutes=minute)
    stops = [(at(0), at(10), SPOTS[0], "event", "a"), (at(24), at(24), SCHOOL, "drop", "s")]
    late, run = block(DRIVE_BACK, "a", 10, 40), block(SCHOOL_DROP, "s", 24, 39)
    assert _overrun([late], stops) == {PERSONAL: _marks([(at(24), at(40))])}
    assert _overrun([late, run], stops) == {PERSONAL: _marks([(at(39), at(40))])}
    assert _overrun([run, block(DRIVE_BACK, "b", 10, 40)], stops) == {}          # another stop's


def test_a_planner_of_mains_that_cant_be_read_fails_and_never_skips():
    with pytest.raises(RuntimeError, match="main's code can't be read: git archive 0000"):
        _main_planner("0" * 40)


def test_the_same_planner_is_reported_as_not_compared_never_as_a_pass(monkeypatch):
    def same():
        raise mains_code.Unchanged("nothing to compare")
    monkeypatch.setattr(mains_code, "baseline", same)
    with pytest.raises(pytest.skip.Exception, match="nothing to compare"):
        test_the_planner_against_mains(0, monkeypatch)


def test_a_broken_helper_beside_the_planner_is_caught(monkeypatch):
    """Review of 9ab19f46: main's planner ran on this branch's drive.same_place, so breaking it broke both alike."""
    from harness import drive
    main = _main_planner(mains_code.git(mains_code.ROOT, "rev-parse", "HEAD").stdout.decode().strip())
    monkeypatch.setattr(drive, "same_place", lambda *a, **kw: False)
    monkeypatch.setattr(new, "same_place", drive.same_place)
    assert main.same_place(HOME, HOME) and main.same_place.__module__.startswith("mains_harness_")
    monkeypatch.setattr(sys.modules[__name__], "_mains", lambda: (main, "HEAD", ""))
    with pytest.raises(AssertionError, match="days, against main's planner at HEAD"):
        test_the_planner_against_mains(0, monkeypatch)


def test_a_field_only_this_branch_has_is_never_dropped(monkeypatch):
    """Review round 2: a main whose Want lacks a field (here day) differs, though every field main has is the same."""
    main = _main_planner(mains_code.git(mains_code.ROOT, "rev-parse", "HEAD").stdout.decode().strip())
    lacking = dataclasses.make_dataclass("Want", [(f.name, f.type, f) for f in dataclasses.fields(main.Want)
                                                  if f.name != "day"], frozen=True)

    def plan(world, **kw):
        p = main.plan(world, **kw)
        return dataclasses.replace(p, wants={k: lacking(**{f.name: getattr(w, f.name) for f in
                                                           dataclasses.fields(lacking)}) for k, w in p.wants.items()})
    old = types.SimpleNamespace(Src=main.Src, Cfg=main.Cfg, World=main.World, Want=lacking, Issue=main.Issue,
                                plan=plan)
    monkeypatch.setattr(sys.modules[__name__], "_mains", lambda: (old, "HEAD", ""))
    with pytest.raises(AssertionError, match="differs from main where the rule doesn't apply"):
        test_the_planner_against_mains(0, monkeypatch)


@pytest.mark.parametrize("seed", range(4))
def test_the_planner_against_mains(seed, monkeypatch):
    old, base, same = _mains()
    rng = random.Random(8_289 + seed)
    kept: list[list] = []
    chain = new._chain

    def recording(stops, *args, **kw):
        kept.append([(s.start, s.end, s.place, s.kind, s.src.key) for s in stops])
        return chain(stops, *args, **kw)

    monkeypatch.setattr(new, "_chain", recording)
    wrong, counted = [], {"same": 0, "rule applies": 0, "free at home": 0}
    for n in range(1000):
        drives = _drives(rng)
        personal, family, at_home = _day(rng)
        kept.clear()
        p_new = _plan(new, personal, family, drives)
        p_old = p_new if same else _plan(old, personal, family, drives)
        assert kept, "the planner no longer calls _chain through the module: this fuzz would see nothing"
        new_by, old_by = _spans(p_new), _spans(p_old)
        what = f"day {seed}.{n}: {personal} {family} {drives}, blocks then {old_by}, now {new_by}"

        def drive(a, b):
            return drives.get(frozenset({a, b}))

        applies, free_ok, by_home, needs = False, set(), [], []
        assert len(kept) == 1
        stops, main = kept[0], [w for w in p_old.wants.values() if w.role in BLOCKS]
        over = _overrun(main, stops)
        for prev, stop, need, inside, _ in _needed(stops, at_home, drive):
            by_home += inside
            needs += need
            during = prev and any(s[0] >= prev[0] and s[1] < prev[1] for s in stops)      # main left from that one
            if inside or during:                       # he is at home around it, but for the drives themselves
                applies = True
                free_ok |= _marks([(max(s, prev[1]) if prev else s, min(e, stop[0]) if stop else e)
                                   for s, e in ((w.start, w.end) for w in main)])
        spans = [(w.start, w.end) for w in main]       # or main left time he is out free, or went over a stop
        applies |= bool(over or _marks(needs) - _marks(spans) or _over(spans, [s[:2] for s in stops]))
        free_ok -= _marks(needs)
        if not applies:
            if _outputs(p_new) != _outputs(p_old):
                wrong.append(f"differs from main where the rule doesn't apply, {what}")
            counted["same"] += 1
            continue
        counted["rule applies"] += 1
        events = [(s.start.astimezone(UTC), s.end.astimezone(UTC)) for s in personal if s.location != HOME]
        freed = False
        if _over([x for spans in new_by.values() for x in spans], events + by_home):       # all calendars together
            wrong.append(f"blocks that overlap or go over an event, {what}")
        for cal in sorted(set(new_by) | set(old_by)):              # every calendar a block is written to
            new_spans, old_spans = new_by.get(cal, []), old_by.get(cal, [])
            if any(e <= s for s, e in new_spans):
                wrong.append(f"an empty block on {cal}, {what}")
            lost = _marks(old_spans + events + by_home) - _marks(new_spans + events + by_home)
            if lost - free_ok - over.get(cal, set()):
                wrong.append(f"busy on {cal} under main, free now at {sorted(lost - free_ok)[:3]}, {what}")
            freed |= bool(lost)
        counted["free at home"] += freed
    print(seed, counted)
    assert counted["same"] and counted["rule applies"]
    assert not wrong, f"{len(wrong)} days, against main's planner at {base or same}:\n" + "\n".join(wrong[:10])
    if same:
        pytest.skip(same)

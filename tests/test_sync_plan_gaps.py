"""The drive-block planner's gaps left by the reviews of 0.28.9, by hand and then over many made-up days: no drive
block goes over something at home wholly between two stops (or before the first, or after the last), none overlaps
another or a stop, on any calendar, and no minute he needs for a drive shows free."""
from __future__ import annotations

import random
from datetime import timedelta

import pytest

import test_sync_plan_fuzz as fz
from harness import sync_plan
from harness.sync_model import DRIVE_BACK, DRIVE_THERE, FAMILY, IMPOSSIBLE, PERSONAL, SCHOOL_DROP, SCHOOL_PICK, Src

HOME, SCHOOL, (A, B), UTC = fz.HOME, fz.SCHOOL, fz.SPOTS[:2], fz.UTC
NOON = fz.DAY.replace(hour=12)
ROLES = {DRIVE_THERE: "there", DRIVE_BACK: "back", SCHOOL_DROP: "drop", SCHOOL_PICK: "pick"}


def _drives(**kw):
    pairs = {"HA": (HOME, A), "HB": (HOME, B), "AB": (A, B), "HS": (HOME, SCHOOL), "SA": (SCHOOL, A)}
    return {frozenset(pairs[name]): minutes for name, minutes in kw.items()}


def _event(uid, start, end, where):
    """Minutes from noon."""
    return Src(PERSONAL, uid, "", NOON + timedelta(minutes=start), NOON + timedelta(minutes=end), False, uid.title(),
               where, calendar_name="me")


def _blocks(personal, drives, family=()):
    """The day's drive and run blocks as (which, from, to), in minutes from noon, and the uids said to be impossible."""
    p = fz._plan(sync_plan, list(personal), list(family), drives)
    m = lambda t: (t - NOON).total_seconds() / 60                       # noqa: E731
    return (sorted((m(w.start), m(w.end), ROLES[w.role]) for w in p.wants.values() if w.role in ROLES),
            sorted(i.key.split("|")[2] for i in p.issues.values() if i.kind == IMPOSSIBLE))


# -- 1: something at home in a gap that holds both blocks, and before the first stop or after the last ----------

@pytest.mark.parametrize("home_at,back,there,late", [
    ((9, 42), (0, 9), (42, 50), []),            # each drive (7, shown as 15) would run into it
    ((20, 30), (0, 15), (35, 50), []),          # clear of both: nothing changes
    ((4, 30), (0, 4), (35, 50), ["home"]),      # he can't be there by its start: said, as in a tight gap
    ((20, 45), (0, 15), (45, 50), ["bank"]),    # nor at the bank from its end
])
def test_a_wide_gap_never_puts_a_block_over_something_at_home(home_at, back, there, late):
    day = [_event("haircut", -60, 0, A), _event("bank", 50, 80, B), _event("home", *home_at, HOME)]
    blocks, said = _blocks(day, _drives(HA=7, HB=7, AB=3))
    assert blocks == [(-75, -60, "there"), (*back, "back"), (*there, "there"), (80, 95, "back")]
    assert said == late


def test_the_days_first_and_last_drives_keep_off_something_at_home_too():
    day = [_event("early", -90, -70, HOME), _event("haircut", -60, 0, A), _event("late", 9, 40, HOME)]
    assert _blocks(day, _drives(HA=7)) == ([(-70, -60, "there"), (0, 9, "back")], [])


def test_a_drop_offs_drive_home_ends_where_something_at_home_begins():
    school = Src(FAMILY, "s", "", NOON, NOON + timedelta(hours=3), False, "School", SCHOOL, calendar_name="Family")
    blocks, said = _blocks([_event("parcel", 8, 20, HOME)], _drives(HS=7), [school])
    assert blocks == [(-15, 8, "drop"), (165, 195, "pick")] and not said


def test_only_one_drive_home_known_still_keeps_off_the_next_stop_and_something_at_home():
    """The other one isn't known yet: the block drawn ends (or starts) at the other stop at the latest."""
    day = [_event("haircut", -60, 0, A), _event("bank", 10, 15, B)]
    assert _blocks(day, _drives(HA=20))[0] == [(-90, -60, "there"), (0, 10, "back")]
    assert _blocks(day, _drives(HB=20))[0] == [(0, 10, "there"), (15, 45, "back")]
    day.append(_event("home", 4, 6, HOME))
    assert _blocks(day, _drives(HA=4))[0] == [(-75, -60, "there"), (0, 4, "back")]


# -- 2: a gap shorter than the round trip home ---------------------------------------------------------------

@pytest.mark.parametrize("gap", [15, 16, 39])                     # 20 home and 20 back out, 5 straight on
def test_a_gap_shorter_than_the_round_trip_is_busy_from_the_last_stops_end(gap):
    day = [_event("haircut", -60, 0, A), _event("bank", gap, 80, B)]
    blocks, said = _blocks(day, _drives(HA=20, HB=20, AB=5))
    assert blocks == [(-90, -60, "there"), (0, gap, "there"), (80, 110, "back")] and not said


def test_a_short_gap_before_a_pickup_is_busy_from_the_last_stops_end():
    school = Src(FAMILY, "s", "", NOON - timedelta(hours=4), NOON, False, "School", SCHOOL, calendar_name="Family")
    blocks, _ = _blocks([_event("haircut", -90, -30, A)], _drives(HA=20, HS=20, SA=5), [school])
    assert (-30, 30, "pick") in blocks


def test_a_short_gap_after_a_pickup_starts_when_a_visit_running_past_it_ends():
    school = Src(FAMILY, "s", "", NOON - timedelta(hours=4), NOON, False, "School", SCHOOL, calendar_name="Family")
    day = [_event("class", 0, 30, SCHOOL), _event("haircut", 50, 80, A)]
    blocks, _ = _blocks(day, _drives(HA=30, HS=30, SA=5), [school])
    assert (30, 50, "there") in blocks and not [b for b in blocks if b[0] < 30 and b[1] > 0]


@pytest.mark.parametrize("bank,straight,want,late", [
    (45, 35, [], ["bank"]),                                             # judged on the 15 he has, not from the pickup
    (45, 10, [(30, 45, "there")], []),
    (90, 35, [(30, 60, "back"), (60, 90, "there")], []),                # the drive home is the visit's, after it
])
def test_he_leaves_a_visit_that_a_pickup_falls_in_when_the_visit_ends(bank, straight, want, late):
    school = Src(FAMILY, "s", "", NOON - timedelta(hours=4), NOON, False, "School", SCHOOL, calendar_name="Family")
    day = [_event("class", -60, 30, SCHOOL), _event("bank", bank, 120, A)]
    blocks, said = _blocks(day, _drives(HA=30, HS=30, SA=straight), [school])
    assert [b for b in blocks if -60 <= b[0] < 120 and b[1] > -60] == want and said == late


@pytest.mark.parametrize("known,straight,late", [("HA", None, ["bank"]), ("HB", None, ["bank"]), ("HA", 5, [])])
def test_a_known_drive_home_longer_than_the_gap_is_said_unless_he_can_go_straight_on(known, straight, late):
    day = [_event("haircut", -60, 0, A), _event("bank", 15, 60, B)]
    blocks, said = _blocks(day, _drives(**{known: 45, **({"AB": straight} if straight else {})}))
    assert [b[:2] for b in blocks if 0 <= b[0] < 15] == [(0, 15)] and said == late


# -- 3: a leg he can't make for something at home --------------------------------------------------------------

@pytest.mark.parametrize("homes,want,late", [
    # 20 home, 10 on: the drive home still has 12 minutes to go at 12:08, when the parcel is done.
    ([(5, 8), (25, 30)], [(0, 5, "back"), (8, 20, "back"), (30, 58, "there")], ["bank", "home0"]),
    ([(5, 8), (12, 14), (25, 30)], [(0, 5, "back"), (8, 12, "back"), (14, 20, "back"), (30, 58, "there")],
     ["bank", "home0"]),
    # Out to the bank takes 30: he'd leave at 12:28, before the last thing begins.
    ([(20, 24), (40, 50)], [(0, 20, "back"), (28, 40, "there"), (50, 58, "there")], ["bank"]),
    # One thing only: what the drive lacks is under it, busy already.
    ([(5, 30)], [(0, 5, "back"), (30, 58, "there")], ["bank", "home0"]),
])
def test_a_leg_he_cant_make_for_something_at_home_keeps_its_drive_minutes(homes, want, late):
    day = [_event("haircut", -60, 0, A), _event("bank", 58, 90, B)]
    day += [_event(f"home{n}", *x, HOME) for n, x in enumerate(homes)]
    blocks, said = _blocks(day, _drives(HA=20, HB=30, AB=10))
    assert [b for b in blocks if 0 <= b[0] < 58] == want and said == late


def test_a_piece_of_a_drive_keeps_its_key_when_another_comes():
    """Else its block is taken off his calendar and made again."""
    def pieces(*homes):
        day = [_event("haircut", -60, 0, A), _event("bank", 58, 90, B)]
        day += [_event(f"home{n}", *x, HOME) for n, x in homes]
        p = fz._plan(sync_plan, day, [], _drives(HA=20, HB=30, AB=10))
        return {k: (w.start, w.end) for k, w in p.wants.items() if "|event-" in k}
    alone = pieces((1, (5, 8)), (2, (25, 28)))
    assert len(alone) == 1
    out_too, earlier = pieces((1, (5, 8)), (2, (40, 48))), pieces((0, (2, 3)), (1, (5, 8)), (2, (25, 28)))
    assert len(out_too) == len(earlier) == 2
    assert alone.items() <= out_too.items() and alone.items() <= earlier.items()


# -- all of it, over made-up days --------------------------------------------------------------------------------

def _any_day(rng):
    """Stops, some in a school day, some begun before the last is over, and things at home anywhere around them."""
    personal, family = [], []
    school = rng.random() < 0.5
    t = start = fz.DAY + timedelta(minutes=rng.randrange(0, 60))
    for n in range(rng.randrange(1, 5)):
        t += timedelta(minutes=rng.choice([rng.randrange(0, 25), rng.randrange(10, 50), rng.randrange(30, 120)]))
        end = t + timedelta(minutes=rng.choice([rng.randrange(1, 15), rng.randrange(10, 90)]))
        personal.append(Src(PERSONAL, f"a{n}", "", t, end, False, f"Visit {n}", rng.choice([SCHOOL, *fz.SPOTS]),
                            calendar_name="me"))
        if rng.random() < 0.8:                                          # else the next one, or the pickup, is during it
            t = end
    if school:
        t += timedelta(minutes=rng.randrange(0, 90))
        family.append(Src(FAMILY, "s", "", start, t, False, "School", SCHOOL, calendar_name="Family"))
    long = int((t - start).total_seconds() // 60)
    for n in range(rng.randrange(0, 7)):
        s = start + timedelta(minutes=rng.randrange(-60, long + 60))
        personal.append(Src(PERSONAL, f"h{n}", "", s, s + timedelta(minutes=rng.choice([2, 5, 10, 20, 45])), False,
                            f"At home {n}", HOME, calendar_name="me"))
    return personal, family


@pytest.mark.parametrize("seed", range(4))
def test_on_any_day_the_blocks_keep_clear_and_no_driving_shows_free(seed, monkeypatch):
    rng = random.Random(31_200 + seed)
    kept = []
    chain = sync_plan._chain

    def recording(stops, *args, **kw):
        kept.append([(s.start, s.end, s.place, s.kind, s.src.key) for s in stops])
        return chain(stops, *args, **kw)

    monkeypatch.setattr(sync_plan, "_chain", recording)
    wrong, unknown, at_home, split = [], 0, 0, 0
    for n in range(1000):
        drives = fz._drives(rng)
        if n % 4:                                                       # three days in four with every drive known
            drives = {k: v if v is not None else 9 for k, v in drives.items()}
        personal, family = _any_day(rng)
        kept.clear()
        p = fz._plan(sync_plan, personal, family, drives)
        assert len(kept) == 1
        stops = kept[0]
        blocks = [(w.role, w.cal, w.start, w.end) for w in p.wants.values() if w.role in ROLES]
        spans = [b[2:] for b in blocks]
        homes = [(s.start.astimezone(UTC), s.end.astimezone(UTC)) for s in personal if s.location == HOME]
        away = [s[:2] for s in stops if s[3] == "event"]
        known = all(v is not None for v in drives.values())
        said = {k.split("|", 1)[1] for k, i in p.issues.items() if i.kind == IMPOSSIBLE}
        need, clear, untold = [], [], False
        for prev, stop, legs, inside, late in fz._needed(stops, homes, lambda a, b: drives.get(frozenset({a, b}))):
            clear += inside
            told = bool(said & {stop and stop[4], *(s.key for s in personal if s.location == HOME
                                                    and (s.start.astimezone(UTC), s.end.astimezone(UTC)) in inside)})
            # A run with a drive not known yet may have no block (said).
            if known or all(x is None or x[3] == "event" for x in (prev, stop)):
                need += legs
                # A known drive he can't make is said, and one drawn short of it is, too.
                untold |= (late or bool(fz._marks(legs) - fz._marks(spans))) and not told
        what = f"day {seed}.{n}: stops {stops}, home {homes}, {drives}, blocks {blocks}"
        if any(e <= s for s, e in spans):
            wrong.append(f"an empty block, {what}")
        if fz._over(spans, clear):                                      # every calendar's blocks together
            wrong.append(f"blocks that overlap or go over something at home, {what}")
        if fz._marks(spans) & fz._marks(away):
            wrong.append(f"a block over a stop, {what}")
        free = fz._marks(need) - fz._marks(spans + away + homes)
        if free:
            wrong.append(f"driving shown free at {sorted(free)[:3]}, {what}")
        if untold:
            wrong.append(f"a drive he can't make, or drawn short, and not said, {what}, said {said}")
        unknown += not known
        at_home += bool(clear)
        split += any("-" in w.key.rsplit("|", 1)[1] for w in p.wants.values())
    assert unknown > 100 and at_home > 300 and split > 10       # it saw every kind of day
    assert not wrong, f"{len(wrong)} days:\n" + "\n".join(wrong[:5])

"""The one sync's planner (sync_plan.py, ONESYNC.md Planning rules 1 to 9): pure, with fake lookups."""
from __future__ import annotations

import random
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

import message_rules
from harness import family_copy
from harness.sync_model import (ATTEND, COPY, DRIVE_BACK, DRIVE_THERE, FAMILY, IMPOSSIBLE, KIDS, MAYBE, PERSONAL, RUN_OFF,
                                SCHOOL_DROP, SCHOOL_PICK, TRIP, UNCLASSIFIED, UNPLACED, Src, want_key)
from harness.sync_plan import Cfg, World, parse_work_hours, plan

TZ = "America/New_York"
Z = ZoneInfo(TZ)
UTC = timezone.utc
HOME = "10 Home St, Town, VA"
SCHOOL = "1 School St, Town, VA"
CLINIC = "2 Clinic Rd, Town, VA"
GYM = "5 Gym Ave, Town, VA"
FAR = "9 Far Rd, Town, VA"            # a known place with no drive time kept yet
ME = "dane@gmail.com"
CFG = Cfg(name="Dane", tz=TZ, home=HOME, work_days=frozenset(range(5)), work_start=time(8),
          work_end=time(17), school_place=SCHOOL)
NOW = datetime(2026, 10, 1, tzinfo=Z)
DEC_14 = datetime(2026, 12, 14, tzinfo=Z)      # a Monday: school runs go on for this week and the next
PLACES = {HOME: HOME, SCHOOL: SCHOOL, CLINIC: CLINIC, GYM: GYM, FAR: FAR, "Zoom": "online"}
DRIVES = {frozenset({HOME, SCHOOL}): 10, frozenset({HOME, CLINIC}): 20, frozenset({SCHOOL, CLINIC}): 12,
          frozenset({HOME, GYM}): 25, frozenset({CLINIC, GYM}): 40}


def at(day: int, hour: int, minute: int = 0, month: int = 12, fold: int = 0) -> datetime:
    return datetime(2026, month, day, hour, minute, tzinfo=Z, fold=fold)


def mine(uid, title, start, end, location="", **kw) -> Src:
    all_day = not isinstance(start, datetime)
    return Src(PERSONAL, uid, "", start, end, all_day, title, location, calendar_name=ME, **kw)


def fam(uid, title, start, end, location="", **kw) -> Src:
    all_day = not isinstance(start, datetime)
    return Src(FAMILY, uid, "", start, end, all_day, title, location, calendar_name="Family", **kw)


def run(personal=(), family=(), classes=None, exceptions=(), now=NOW, cfg=CFG, kept=()):
    world = World(list(personal), list(family), dict(classes or {}), frozenset(exceptions), cfg, now,
                  frozenset(kept))
    return plan(world, drive=lambda a, b: DRIVES.get(frozenset({a, b})), place=PLACES.get)


def span(p, key):
    w = p.wants[key]
    return (w.start, w.end)


def k(role, src: Src, leg=""):
    return want_key(role, src.key, leg)


# -- work hours -------------------------------------------------------------------------------------

@pytest.mark.parametrize("text,want", [
    ("Mon-Fri 08:00-17:30", (frozenset(range(5)), time(8), time(17, 30))),
    ("Mon,Wed,Fri 9:00-17:00", (frozenset({0, 2, 4}), time(9), time(17))),
    ("mon - thu, sat 7:30 - 12:00", (frozenset({0, 1, 2, 3, 5}), time(7, 30), time(12))),
    ("Sat-Mon 10:00-14:00", (frozenset({5, 6, 0}), time(10), time(14))),
    ("Monday-Friday 08:00-17:00", (frozenset(range(5)), time(8), time(17))),
    ("Mon-Fri 17:00-08:00", None),
    ("Mon-Fri 8-17", None),
    ("weekdays 08:00-17:00", None),
    ("Mon-Fri 25:00-26:00", None),
    ("", None),
])
def test_parse_work_hours(text, want):
    assert parse_work_hours(text) == want


# -- rule 1: copies ---------------------------------------------------------------------------------

PT = mine("pt", "PT", at(14, 10), at(14, 11), CLINIC)


@pytest.mark.parametrize("src,copied", [
    (PT, True),
    (mine("d1", "Doctor", at(14, 13), at(14, 14), partstat="DECLINED"), False),
    (mine("d2", "Dentist", at(14, 13), at(14, 14), partstat="NEEDS-ACTION"), False),
    (mine("d3", "Dentist", at(14, 13), at(14, 14), partstat="ACCEPTED"), True),
    (mine("d4", "Doctor", at(14, 13), at(14, 14), transparent=True), False),
    (mine("d5", "Doctor", at(14, 13), at(14, 14), cancelled=True), False),
    (mine("d6", "Doctor", at(14, 13), at(14, 14), ours=True), False),
    (mine("d7", "Doctor", at(14, 13), at(14, 14), organizer="office@clinic.example"), False),
    (mine("d8", "Team standup", at(14, 13), at(14, 14)), False),
])
def test_copies_follow_family_copy_rules(src, copied):
    p = run([src])
    key = k(COPY, src)
    assert (key in p.wants) == copied
    if copied:
        w = p.wants[key]
        assert (w.cal, w.role, w.source, w.day, w.all_day) == (FAMILY, COPY, src.key, "2026-12-14", False)
        assert w.title.startswith("Dane - ")
        assert (w.start, w.end) == (src.start, src.end)


def test_no_name_means_no_copies():
    p = run([PT], cfg=Cfg(**{**CFG.__dict__, "name": ""}))
    assert not [w for w in p.wants.values() if w.cal == FAMILY]
    assert k(DRIVE_THERE, PT, "there") in p.wants


STAY = mine("stay", "Stay at Hilton", date(2026, 12, 14), date(2026, 12, 17))
FLIGHT = mine("fl", "Flight to Denver (UA 123)", at(14, 7), at(14, 9))


def test_trip_is_one_block_and_quiets_copies_school_runs_and_drives():
    doctor = mine("doc", "Doctor", at(15, 10), at(15, 11), CLINIC)
    school = fam("sch", "School", at(15, 8), at(15, 15))
    kids = fam("kid", "Alyssa haircut", at(15, 13), at(15, 14))
    after = mine("pt2", "PT", at(17, 10), at(17, 11), CLINIC)   # the day after the trip: local again
    p = run([STAY, FLIGHT, doctor, after], [school, kids], {school.key: "school", kids.key: "kids"}, now=DEC_14)
    trip = p.wants[k(TRIP, STAY)]
    assert (trip.cal, trip.role, trip.all_day) == (FAMILY, TRIP, True)
    assert (trip.start, trip.end, trip.day) == (date(2026, 12, 14), date(2026, 12, 17), "2026-12-14")
    assert trip.title.startswith("Dane - Denver (out Mon 7:00 AM UA 123")
    assert k(COPY, doctor) not in p.wants                        # quiet: the trip says he's away
    assert k(COPY, FLIGHT) not in p.wants
    assert not [w for w in p.wants.values() if w.source in (doctor.key, school.key, kids.key)]
    assert k(DRIVE_THERE, after, "there") in p.wants
    assert not p.issues


def test_a_day_away_gives_no_block_for_the_children_and_every_day_he_may_be_home_does():
    """The trip: the 14th to the 16th, all day. Nothing says when he leaves or is back, so those two keep theirs."""
    out = [fam(f"k{d}", "Haircut", at(d, 13), at(d, 14)) for d in (11, 14, 15, 16, 17)]
    for cls, role in (("kids", KIDS), ("", MAYBE)):
        p = run([STAY], out, {e.key: cls for e in out}, now=at(10, 9))
        assert {w.day for w in p.wants.values() if w.role == role} == {f"2026-12-{d}" for d in (11, 14, 16, 17)}
        assert len(p.issues) == (4 if role == MAYBE else 0)       # and none waits to be sorted for the day away
    show = fam("sh", "Recital", at(15, 13), at(15, 14))           # one he goes to: his answer stands
    assert k(ATTEND, show) in run([STAY], [show], {show.key: "attend"}).wants


def test_away_is_judged_by_the_stays_own_times_on_the_days_he_leaves_and_comes_back():
    """An overnight stay from Monday 6 PM to Wednesday noon. Monday's 1 to 3 PM keeps its block (he hasn't left), and
    Wednesday's 3 PM pickup keeps it (he is back). Tuesday has none. An event over either edge keeps the part he
    is there for: before he leaves, after he is back."""
    stay = mine("st", "Stay at Hilton", at(14, 18), at(16, 12))
    early = fam("k1", "Haircut", at(14, 13), at(14, 15))
    pick = fam("k2", "Pickup", at(16, 15), at(16, 16))
    gone = fam("k3", "Haircut", at(15, 13), at(15, 14))
    late = mine("st2", "Stay at Inn", at(17, 16, 30), at(19, 10))               # Thursday 4:30 PM
    over_out = fam("k4", "Practice", at(17, 15), at(17, 20))                     # crosses his leaving
    over_in = fam("k5", "Practice", at(16, 10), at(16, 14))                      # crosses his return
    fam_ = [early, pick, gone, over_out, over_in]
    p = run([stay, late], fam_, {e.key: "kids" for e in fam_}, now=at(10, 9))
    assert span(p, k(KIDS, early)) == (at(14, 13), at(14, 15))
    assert span(p, k(KIDS, pick)) == (at(16, 15), at(16, 16))
    assert k(KIDS, gone) not in p.wants
    assert span(p, k(KIDS, over_out)) == (at(17, 15), at(17, 16, 30))
    assert span(p, k(KIDS, over_in)) == (at(16, 12), at(16, 14))
    assert not [w for w in p.wants.values() if w.role == KIDS and w.start.tzinfo != UTC]
    assert p.trip_days == {date(2026, 12, d) for d in (14, 15, 16, 17, 18, 19)}      # what the self-test reads


def flight(uid, start, end, city="Denver"):
    return mine(uid, f"Flight to {city} (UA 123)", start, end)


def left(p, day: int) -> list[tuple[datetime, datetime]]:
    """The kids blocks of a day in December, in order."""
    return sorted((w.start, w.end) for w in p.wants.values() if w.role == KIDS and w.day == f"2026-12-{day}")


@pytest.mark.parametrize("more,first,last", [
    ([], [(8, 17)], [(8, 17)]),
    ([flight("o", at(14, 19), at(14, 22))], [(8, 17)], [(8, 17)]),                        # out at 7 PM: home all day
    ([flight("o", at(14, 13), at(14, 16))], [(8, 13)], [(8, 17)]),
    ([flight("o", at(14, 13), at(14, 14)), flight("o2", at(14, 15), at(14, 17))], [(8, 13)], [(8, 17)]),   # a connection
    ([flight("i", at(14, 7), at(14, 9)), flight("o", at(14, 16), at(14, 19))], [(8, 16)], [(8, 17)]),    # home between
    ([flight("i", at(14, 7), at(14, 9)), flight("o", at(14, 14), at(14, 15)), flight("o2", at(14, 16), at(14, 19))],
     [(8, 14)], [(8, 17)]),                                                               # and out by a connection
    ([flight("o", at(14, 8), at(14, 10)), flight("o2", at(14, 14), at(14, 17))], [], [(8, 17)]),          # four hours: one
    ([flight("o", at(14, 9), at(14, 10)), flight("o2", at(14, 13), at(14, 14)), flight("o3", at(14, 17), at(14, 19))],
     [(8, 9)], [(8, 17)]),                                                                # three legs, each soon after
    ([flight("b", at(16, 9), at(16, 12))], [(8, 17)], [(12, 17)]),
    ([flight("b", at(15, 23), at(16, 9))], [(8, 17)], [(9, 17)]),                         # overnight, landing at 9
    ([flight("b", at(16, 19), at(16, 22))], [(8, 17)], []),                               # not back before 10 PM
    ([flight("b", at(16, 8), at(16, 9)), flight("b2", at(16, 10), at(16, 11))], [(8, 17)], [(11, 17)]),
    ([flight("i", at(13, 23), at(14, 9))], [(8, 17)], [(8, 17)]),                         # home from another trip
    ([mine("d", "Drive to Denver", at(14, 12), at(14, 16))], [(8, 12)], [(8, 17)]),
    ([mine("d", "Driving to the Hilton", at(14, 12), at(14, 16))], [(8, 12)], [(8, 17)]),
    ([mine("d", "Drive home", at(16, 9), at(16, 13))], [(8, 17)], [(13, 17)]),
    ([mine("d", "Drive back from Denver", at(16, 9), at(16, 13))], [(8, 17)], [(13, 17)]),
    ([mine("d", "Drive to the", at(14, 9), at(14, 10))], [(8, 17)], [(8, 17)]),           # names no place
    ([mine("d", "Drive home from the", at(16, 9), at(16, 10))], [(8, 17)], [(8, 17)]),
    ([mine("d", "Drive to dentist", at(14, 9), at(14, 10))], [(8, 17)], [(8, 17)]),       # not of the trip
    ([mine("d", "Drive home from dentist", at(16, 9), at(16, 10))], [(8, 17)], [(8, 17)]),
    ([mine("d", "Drive home", at(14, 9), at(14, 10))], [(8, 17)], [(8, 17)]),
    ([mine("m", "Lunch", at(14, 12), at(14, 13)), mine("m2", "Lunch", at(16, 12), at(16, 13))], [(8, 17)], [(8, 17)]),
    ([mine("o", "Flight to Denver (UA 123)", at(14, 9), at(14, 12), transparent=True)], [(8, 17)], [(8, 17)]),
    ([mine("o", "Flight to Denver (UA 123)", at(14, 9), at(14, 12), organizer="a@agency.example",
           partstat="ACCEPTED")], [(8, 17)], [(8, 17)]),                                  # someone else's words
])
def test_on_the_day_he_leaves_and_the_day_he_is_back_only_a_flight_or_drive_takes_hours_off(more, first, last):
    """The review's case: an all-day stay, a flight out at 7 PM, the children all day. He is home until he goes."""
    stay = mine("s", "Stay at Hilton", date(2026, 12, 14), date(2026, 12, 17), "Hilton, 1 Main St, Denver, CO")
    kids = [fam(f"k{d}", "No school", at(d, 8), at(d, 17)) for d in (14, 15, 16)]
    p = run([stay, *more], kids, {e.key: "kids" for e in kids}, now=at(10, 9))
    assert left(p, 14) == [(at(14, a), at(14, b)) for a, b in first]
    assert left(p, 15) == []
    assert left(p, 16) == [(at(16, a), at(16, b)) for a, b in last]
    assert p.trip_days == {date(2026, 12, d) for d in (14, 15, 16)}


@pytest.mark.parametrize("nights", [1, 2])
def test_a_one_night_stay_with_no_times_takes_nothing_off(nights):
    """On his calendar for the one day, or for the day he goes and the day he is back."""
    stay = mine("s", "Stay at Hilton", date(2026, 12, 14), date(2026, 12, 14 + nights))
    kids = [fam(f"k{d}", "No school", at(d, 8), at(d, 17)) for d in (14, 15)]
    p = run([stay], kids, {e.key: "kids" for e in kids}, now=at(10, 9))
    assert left(p, 14) == [(at(14, 8), at(14, 17))] and left(p, 15) == [(at(15, 8), at(15, 17))]
    if nights == 1:         # there and back in a day: from the first flight to the last
        p = run([stay, flight("o", at(14, 9), at(14, 10)), flight("b", at(14, 14), at(14, 15))], kids,
                {e.key: "kids" for e in kids}, now=at(10, 9))
        assert left(p, 14) == [(at(14, 8), at(14, 9)), (at(14, 15), at(14, 17))]


@pytest.mark.parametrize("a,b,home", [
    ((14, 16), (16, 18), (14, 18)),                 # out of one and into the next on the 16th
    ((14, 15), (15, 16), (14, 16)),                 # one night each
    ((14, 14), (14, 16), (14, 16)),                 # the first is only the day he leaves
    ((14, 15), (16, 17), (14, 15, 16, 17)),         # the night of the 15th is nobody's: he may have been home
])
def test_two_stays_back_to_back_have_him_away_on_the_day_between(a, b, home):
    stays = [mine(f"s{i}", f"Stay at Inn {i}", date(2026, 12, x), date(2026, 12, y + 1))
             for i, (x, y) in enumerate((a, b))]
    kids = [fam(f"k{d}", "No school", at(d, 8), at(d, 17)) for d in range(14, 19)]
    for personal in (stays, stays[::-1]):
        p = run(personal, kids, {e.key: "kids" for e in kids}, now=at(10, 9))
        assert {d for d in range(14, b[1] + 1) if left(p, d)} == set(home)


def test_a_stay_with_times_meeting_an_all_day_one_has_him_away_on_the_day_between():
    first = mine("s1", "Stay at Inn", at(14, 12), at(16, 11))
    then = mine("s2", "Stay at Hilton", date(2026, 12, 16), date(2026, 12, 19))
    kids = [fam(f"k{d}", "No school", at(d, 8), at(d, 17)) for d in range(14, 19)]
    p = run([first, then], kids, {e.key: "kids" for e in kids}, now=at(10, 9))
    assert left(p, 14) == [(at(14, 8), at(14, 12))]                                       # its own times
    assert [left(p, d) for d in (15, 16, 17)] == [[], [], []] and left(p, 18) == [(at(18, 8), at(18, 17))]


def test_the_days_of_a_stay_are_his_own_days_when_the_clocks_change():
    """The clocks go back in the night to Sunday, November 1, a day of 25 hours, and forward on March 14, 2027, one
    of 23. Blocks just past midnight on each side stay, and the hour that comes twice is told apart."""
    cfg = Cfg(**{**CFG.__dict__, "work_days": frozenset(range(7)), "work_start": time(0), "work_end": time(23, 59)})
    for sun in (datetime(2026, 11, 1), datetime(2027, 3, 14)):
        def t(days, hour, minute=0, fold=0, sun=sun):
            return (sun + timedelta(days=days)).replace(hour=hour, minute=minute, tzinfo=Z, fold=fold)
        kids = [fam("a", "Sitter", t(-1, 23), t(-1, 23, 50)), fam("b", "Sitter", t(0, 0, 5), t(0, 0, 50)),
                fam("c", "Sitter", t(0, 23, 5), t(0, 23, 50)), fam("d", "Sitter", t(1, 0, 5), t(1, 0, 50))]
        stay = mine("s", "Stay at Hilton", (sun - timedelta(days=1)).date(), (sun + timedelta(days=2)).date())
        p = run([stay], kids, {e.key: "kids" for e in kids}, now=t(-5, 9), cfg=cfg)
        assert {w.source for w in p.wants.values() if w.role == KIDS} == {kids[0].key, kids[3].key}
    back = mine("s", "Stay at Hilton", date(2026, 10, 30), date(2026, 11, 2))
    land = flight("b", at(1, 0, 30, 11), at(1, 1, 30, 11, fold=1))
    kid = fam("k", "Sitter", at(1, 1, 45, 11), at(1, 3, 0, 11))                         # 1:45 the first time
    p = run([back, land], [kid], {kid.key: "kids"}, now=at(28, 9, 0, 10), cfg=cfg)
    assert span(p, k(KIDS, kid)) == (at(1, 1, 30, 11, fold=1).astimezone(UTC), at(1, 3, 0, 11).astimezone(UTC))


def test_a_stay_inside_a_work_day_splits_the_block_around_it():
    stay = mine("st", "Stay at Hilton", at(15, 10), at(15, 11))
    kids = fam("k", "Haircut", at(15, 9), at(15, 12))
    for cls, role in (("kids", KIDS), ("", MAYBE)):
        p = run([stay], [kids], {kids.key: cls}, now=at(10, 9))
        assert span(p, k(role, kids)) == (at(15, 9), at(15, 10))
        assert span(p, k(role, kids, "part2")) == (at(15, 11), at(15, 12))
        assert len([i for i in p.issues.values() if i.kind == UNCLASSIFIED]) == (role == MAYBE)


def test_a_copy_inside_a_trip_already_on_family_is_followed_and_one_not_there_is_never_added():
    doctor = mine("doc", "Doctor", at(15, 10), at(15, 11), CLINIC)
    moved = mine("doc", "Doctor", at(15, 14), at(15, 15), CLINIC)
    assert k(COPY, doctor) not in run([STAY, FLIGHT, doctor]).wants            # not there: never added
    # The sync's own copy is there (its want key): kept, and it follows the event.
    p = run([STAY, FLIGHT, moved], kept={k(COPY, doctor)})
    assert span(p, k(COPY, moved)) == (at(15, 14).astimezone(UTC), at(15, 15).astimezone(UTC))
    # The old copier's copy is there (its copy key, family_copy._key): the same.
    p = run([STAY, FLIGHT, doctor], kept={family_copy._key(doctor.occurrence())})
    assert span(p, k(COPY, doctor)) == (at(15, 10).astimezone(UTC), at(15, 11).astimezone(UTC))
    assert k(COPY, FLIGHT) not in p.wants


# -- rules 2 and 7: kids and maybe-busy blocks -------------------------------------------------------

@pytest.mark.parametrize("start,end,want", [
    (at(14, 16), at(14, 19), (at(14, 16), at(14, 17))),         # clipped to work hours
    (at(14, 6), at(14, 9), (at(14, 8), at(14, 9))),
    (at(14, 10), at(14, 11), (at(14, 10), at(14, 11))),
    (at(14, 18), at(14, 19), None),                              # after work
    (at(12, 10), at(12, 11), None),                              # Saturday
    (at(14, 16), at(15, 10), None),                              # multi-day
    (date(2026, 12, 14), date(2026, 12, 15), None),              # all-day
])
def test_kids_block_only_over_work_hours(start, end, want):
    src = fam("k", "Alyssa dentist", start, end)
    p = run(family=[src], classes={src.key: "kids"})
    got = p.wants.get(k(KIDS, src))
    assert (got and (got.start, got.end)) == (want if want else None)
    if got:
        assert (got.cal, got.title, got.day, got.source) == (PERSONAL, f"Watching kids ({src.title})", "2026-12-14", src.key)


@pytest.mark.parametrize("flag", ["transparent", "cancelled", "ours"])
def test_family_events_not_busy_give_nothing(flag):
    src = fam("k", "Alyssa dentist", at(14, 10), at(14, 11), **{flag: True})
    assert run(family=[src], classes={src.key: "kids"}).wants == {}


def test_unclassified_gives_maybe_busy_and_an_issue():
    lunch = fam("u1", "Lunch thing", at(14, 12), at(14, 13))
    evening = fam("u2", "Dinner", at(14, 19), at(14, 20))
    nothing = fam("u3", "Grandma visits", at(14, 12), at(14, 13))
    p = run(family=[lunch, evening, nothing], classes={nothing.key: "none"})
    assert set(p.wants) == {k(MAYBE, lunch)}
    w = p.wants[k(MAYBE, lunch)]
    assert (w.title, w.start, w.end) == ("Maybe busy: Lunch thing", at(14, 12), at(14, 13))
    issue = p.issues[f"{UNCLASSIFIED}|{lunch.key}"]
    assert issue.due == at(14, 12)
    assert issue.detail == "Lunch thing on Mon Dec 14 at 12:00 PM isn't sorted yet, so it shows as maybe busy."
    assert len(p.issues) == 1


# -- rules 3 and 5: attend and drives ----------------------------------------------------------------

def test_attend_gets_block_and_drives():
    recital = fam("r", "Recital", at(15, 18), at(15, 19), GYM)
    p = run(family=[recital], classes={recital.key: "attend"})
    assert span(p, k(ATTEND, recital)) == (at(15, 18), at(15, 19))
    assert p.wants[k(ATTEND, recital)].title == "Recital"
    assert span(p, k(DRIVE_THERE, recital, "there")) == (at(15, 17, 30), at(15, 18))   # 25 rounds to 30
    assert span(p, k(DRIVE_BACK, recital, "back")) == (at(15, 19), at(15, 19, 30))
    assert p.wants[k(DRIVE_THERE, recital, "there")].title == "Drive to Recital"
    assert p.wants[k(DRIVE_BACK, recital, "back")].title == "Drive back from Recital"


def test_own_events_get_drives_but_not_calls_online_or_unanswered():
    online = mine("o", "PT", at(14, 13), at(14, 14), "Zoom")
    call = mine("c", "Doctor", at(14, 15), at(14, 16), "555-123-4567")
    invited = mine("i", "Lunch", at(14, 12), at(14, 13), GYM, partstat="NEEDS-ACTION")
    free = mine("f", "Gym", at(14, 17), at(14, 18), GYM, transparent=True)
    no_place = mine("n", "Haircut", at(14, 18), at(14, 19))
    p = run([PT, online, call, invited, free, no_place])
    drives = {w.key for w in p.wants.values() if w.role in (DRIVE_THERE, DRIVE_BACK)}
    assert drives == {k(DRIVE_THERE, PT, "there"), k(DRIVE_BACK, PT, "back")}
    assert span(p, k(DRIVE_THERE, PT, "there")) == (at(14, 9, 30), at(14, 10))
    assert not p.issues


def test_chain_goes_straight_on_when_there_is_no_time_for_home():
    gym = mine("g", "Gym", at(14, 11, 41), at(14, 12, 30), GYM)   # 41 minutes after PT: home would take 45
    p = run([PT, gym])
    assert span(p, k(DRIVE_THERE, PT, "there")) == (at(14, 9, 30), at(14, 10))
    assert k(DRIVE_BACK, PT, "back") not in p.wants                # his way on is the gym's drive there
    assert span(p, k(DRIVE_THERE, gym, "there")) == (at(14, 11), at(14, 11, 41))   # 40 rounds to 45, from PT's end
    assert span(p, k(DRIVE_BACK, gym, "back")) == (at(14, 12, 30), at(14, 13))
    assert not p.issues


def test_chain_goes_home_between_when_there_is_time():
    gym = mine("g", "Gym", at(14, 12), at(14, 12, 45), GYM)      # an hour after PT: 20 home and 25 out, 30 + 30 rounded
    p = run([PT, gym])
    assert span(p, k(DRIVE_BACK, PT, "back")) == (at(14, 11), at(14, 11, 30))
    assert span(p, k(DRIVE_THERE, gym, "there")) == (at(14, 11, 30), at(14, 12))
    assert not p.issues


@pytest.mark.parametrize("minute", range(45, 60))
def test_a_gap_that_holds_the_round_trip_but_not_its_two_blocks_goes_straight_on(minute):
    """0.28.9: the round trip as found (20 + 25) fits, its blocks (30 + 30) don't: one block fills the gap."""
    gym = mine("g", "Gym", at(14, 11, minute), at(14, 12, 30), GYM)
    p = run([PT, gym])
    assert k(DRIVE_BACK, PT, "back") not in p.wants
    assert span(p, k(DRIVE_THERE, gym, "there")) == (PT.end, gym.start) == (at(14, 11), at(14, 11, minute))
    assert not p.issues


def test_impossible_transfer_gives_no_block_and_an_issue():
    gym = mine("g", "Gym", at(14, 11, 10), at(14, 12), GYM)
    p = run([PT, gym])
    assert k(DRIVE_THERE, gym, "there") not in p.wants
    assert k(DRIVE_BACK, PT, "back") not in p.wants
    assert span(p, k(DRIVE_BACK, gym, "back")) == (at(14, 12), at(14, 12, 30))
    issue = p.issues[f"{IMPOSSIBLE}|{gym.key}"]
    assert issue.due == at(14, 11, 10)
    assert issue.detail == ("No time to get to Gym on Mon Dec 14 at 11:10 AM: the drive from PT takes 40 minutes, "
                            "and there are 10 minutes between.")


def test_same_place_back_to_back_needs_no_drive_between():
    second = mine("pt2", "Doctor", at(14, 11), at(14, 12), CLINIC)
    p = run([PT, second])
    assert {w.key for w in p.wants.values() if w.role in (DRIVE_THERE, DRIVE_BACK)} == {
        k(DRIVE_THERE, PT, "there"), k(DRIVE_BACK, second, "back")}


@pytest.mark.parametrize("location,detail", [
    ("Somewhere vague", "No drive time for Massage on Mon Dec 14 at 2:00 PM: the place isn't known yet."),
    (FAR, "No drive time for Massage on Mon Dec 14 at 2:00 PM: the drive time isn't known yet."),
])
def test_unplaced_gives_no_block_and_an_issue(location, detail):
    massage = mine("m", "Massage", at(14, 14), at(14, 15), location)
    p = run([massage])
    assert not [w for w in p.wants.values() if w.source == massage.key and w.cal == PERSONAL]
    issue = p.issues[f"{UNPLACED}|{massage.key}"]
    assert (issue.kind, issue.detail, issue.due) == (UNPLACED, detail, at(14, 14))


def test_no_issue_for_an_event_already_started():
    massage = mine("m", "Massage", at(14, 14), at(14, 15), "Somewhere vague")
    assert run([massage], now=at(14, 14, 30)).issues == {}


# -- rule 4: school runs -----------------------------------------------------------------------------

def test_school_runs_from_home():
    school = fam("s", "School", at(16, 8), at(16, 15))
    p = run(family=[school], classes={school.key: "school"}, now=DEC_14)
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, 8, 15))
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 14, 45), at(16, 15, 15))
    assert p.wants[k(SCHOOL_DROP, school, "drop")].title == "School drop-off"
    assert p.wants[k(SCHOOL_PICK, school, "pick")].title == "School pickup"
    assert len(p.wants) == 2 and not p.issues


def test_a_drop_off_covers_the_drive_home_unless_he_goes_straight_on():
    """0.28.4 (Dane, Dec 13): the drive home after a drop-off is blocked, as it is after a pickup."""
    school = fam("s", "School", at(16, 8), at(16, 15))
    drop, classes = k(SCHOOL_DROP, school, "drop"), {school.key: "school"}
    # Time to go home first: 10 home and 20 out, with 60 between. Both drives, and no overlap.
    late = mine("pt", "PT", at(16, 9), at(16, 10), CLINIC)
    p = run([late], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 7, 45), at(16, 8, 15))
    assert span(p, k(DRIVE_THERE, late, "there")) == (at(16, 8, 30), at(16, 9))
    # 30 between: the round trip as found (10 + 20), not its blocks (15 + 30). 0.28.9: straight on, filling the gap.
    tight = mine("pt", "PT", at(16, 8, 30), at(16, 9, 30), CLINIC)
    p = run([tight], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 7, 45), at(16, 8))
    assert span(p, k(DRIVE_THERE, tight, "there")) == (at(16, 8), at(16, 8, 30))
    # 45 between: both blocks fit exactly, so he goes home first.
    fits = mine("pt", "PT", at(16, 8, 45), at(16, 9, 30), CLINIC)
    p = run([fits], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 7, 45), at(16, 8, 15))
    assert span(p, k(DRIVE_THERE, fits, "there")) == (at(16, 8, 15), at(16, 8, 45))
    # 20 between: straight on, so the block ends at the school and his own drive starts there, filling the gap.
    soon = mine("pt", "PT", at(16, 8, 20), at(16, 9, 30), CLINIC)
    p = run([soon], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 7, 45), at(16, 8))
    assert span(p, k(DRIVE_THERE, soon, "there")) == (at(16, 8), at(16, 8, 20))


def test_a_drop_off_with_one_drive_not_known_yet():
    """No way home kept yet: the block still holds the way there, and it is said. No way there: no block.
    The pickup is off by hand, so the drop-off is the day's last stop and its way home is looked up."""
    school = fam("s", "School", at(16, 8), at(16, 15))
    off = frozenset({(SCHOOL_PICK, "2026-12-16", school.key)})
    world = World([], [school], {school.key: "school"}, off, CFG, DEC_14)
    for missing, block in (((SCHOOL, HOME), (at(16, 7, 45), at(16, 8))), ((HOME, SCHOOL), None)):
        p = plan(world, place=PLACES.get,
                 drive=lambda a, b: None if (a, b) == missing else DRIVES.get(frozenset({a, b})))
        key = k(SCHOOL_DROP, school, "drop")
        assert (span(p, key) if key in p.wants else None) == block
        assert f"{UNPLACED}|{school.key}" in p.issues


def test_school_pickup_from_his_last_stop():
    school = fam("s", "School", at(16, 8), at(16, 15))
    pt = mine("pt", "PT", at(16, 14), at(16, 14, 40), CLINIC)
    p = run([pt], [school], {school.key: "school"}, now=DEC_14)
    # 20 minutes after PT; home and back to school would take 30: straight on, filling the gap.
    assert k(DRIVE_BACK, pt, "back") not in p.wants
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 14, 40), at(16, 15, 15))


def test_already_at_school_pickup_has_no_drive_in():
    school = fam("s", "School", at(18, 8), at(18, 15))
    teach = mine("t", "Computer class", at(18, 8), at(18, 15), SCHOOL)
    p = run([teach], [school], {school.key: "school"}, now=DEC_14)
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(18, 7, 45), at(18, 8))
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(18, 15), at(18, 15, 15))
    assert not [w for w in p.wants.values() if w.source == teach.key and w.cal == PERSONAL]


def test_school_with_no_place_known_is_an_issue():
    school = fam("s", "School", at(16, 8), at(16, 15))
    p = run(family=[school], classes={school.key: "school"}, cfg=Cfg(**{**CFG.__dict__, "school_place": ""}),
            now=DEC_14)
    assert p.wants == {}
    assert p.issues[f"{UNPLACED}|{school.key}"].detail == (
        "No drive time for the school drop-off on Wed Dec 16 at 8:00 AM: the place isn't known yet.")


def test_school_runs_go_on_for_this_week_and_next_only():
    """0.28.3, his rule of Nov 28: both runs every school day, only for this week and next."""
    days = {d: fam(f"s{d}", "School", at(d, 8), at(d, 15)) for d in (9, 10, 15, 18, 20, 21, 22, 29)}
    classes = {s.key: "school" for s in days.values()}

    def run_days(now):
        p = run(family=days.values(), classes=classes, now=now)
        assert not p.issues
        drops = {w.source for w in p.wants.values() if w.role == SCHOOL_DROP}
        assert drops == {w.source for w in p.wants.values() if w.role == SCHOOL_PICK} and len(p.wants) == 2 * len(drops)
        return {d for d, s in days.items() if s.key in drops}
    # Wednesday Dec 9: this week ends Sunday Dec 13 and next week Sunday Dec 20.
    assert run_days(at(9, 12)) == {9, 10, 15, 18, 20}
    assert run_days(at(13, 23, 59)) == {9, 10, 15, 18, 20}      # the same on that Sunday night
    assert run_days(at(14, 0)) == {15, 18, 20, 21, 22}   # Monday: the week of Dec 21 is next week, last week is over


def test_the_school_window_is_this_monday_up_to_the_monday_after_next_wherever_the_times_are_written():
    """Half open, by his own midnight: the first moment of this Monday is in, the first of the Monday after
    next is out, and a school day written in another zone is judged by the same moment."""
    tokyo = ZoneInfo("Asia/Tokyo")
    edges = {"last Sunday night": (at(13, 23, 59), False), "this Monday": (at(14, 0), True),
             "next Sunday night": (at(27, 23, 59), True), "the Monday after next": (at(28, 0), False)}
    for zone in (Z, UTC, tokyo):
        for name, (start, wanted) in edges.items():
            s = fam("s", "School", start.astimezone(zone), (start + timedelta(hours=6)).astimezone(zone))
            for now in (at(14, 0), at(16, 12), at(20, 23, 59)):
                p = run(family=[s], classes={s.key: "school"}, now=now)
                assert bool(p.wants) is wanted and not p.issues, (name, zone, now)


def test_a_run_of_last_week_already_on_gmail_is_followed_and_never_a_new_one_made():
    sunday = fam("s", "School", at(13, 8), at(13, 15))
    classes, monday = {sunday.key: "school"}, at(14, 0, 5)
    assert run(family=[sunday], classes=classes, now=monday).wants == {}
    pick = k(SCHOOL_PICK, sunday, "pick")
    p = run(family=[sunday], classes=classes, now=monday, kept={pick})
    assert set(p.wants) == {pick}
    assert p.wants[pick] == run(family=[sunday], classes=classes, now=at(13, 12)).wants[pick]     # as it was


# -- a school run one of his appointments is in the way of: the other parent has it (0.28.3) ---------------

def _without_school(personal, family=(), classes=None):
    return run(personal, family, classes, now=DEC_14)


@pytest.mark.parametrize("start,end,place,gone,why", [
    ((7, 30), (8, 30), CLINIC, "drop", "going on at the school day's start"),
    ((7, 0), (7, 50), CLINIC, "drop", "ends 10 minutes before; the drive from there takes 12"),
    ((7, 0), (7, 55), "", "drop", "a call that ends 5 minutes before; the drive from home takes 10"),
    ((7, 0), (7, 55), HOME, "drop", "the same at home"),
    ((8, 5), (9, 0), CLINIC, "drop", "starts 5 minutes after; the drive there from the school takes 12"),
    ((14, 30), (15, 30), CLINIC, "pick", "going on at the school day's end"),
    ((7, 0), (7, 48), CLINIC, "", "ends in good time: 12 minutes for a 12 minute drive"),
    ((7, 0), (7, 50), "", "", "a call that ends in good time"),
    ((8, 5), (9, 0), "", "", "a call after the drop-off: he goes straight on"),
    ((8, 0), (15, 0), SCHOOL, "", "at the school itself: he is there"),
    ((10, 0), (11, 0), CLINIC, "", "hours from either run"),
])
def test_an_appointment_in_the_way_of_a_school_run_gives_it_to_the_other_parent(start, end, place, gone, why):
    school = fam("s", "School", at(16, 8), at(16, 15))
    appt = mine("a", "Checkup", at(16, *start), at(16, *end), place)
    p = run([appt], [school], {school.key: "school"}, now=DEC_14)
    runs = {w.role for w in p.wants.values() if w.source == school.key}
    assert runs == {SCHOOL_DROP, SCHOOL_PICK} - {{"drop": SCHOOL_DROP, "pick": SCHOOL_PICK}.get(gone)}, why
    assert not [i for i in p.issues.values() if i.kind == IMPOSSIBLE], why
    if gone:
        # The appointment's own copy and drives are exactly those of a day with no school day at all.
        alone = _without_school([appt])
        his = {k: w for k, w in p.wants.items() if w.source == appt.key}
        assert his == alone.wants, why


def test_a_run_given_to_the_other_parent_is_no_stop_and_the_days_other_run_stands():
    school = fam("s", "School", at(16, 8), at(16, 15))
    pt = mine("pt", "PT", at(16, 8), at(16, 9), CLINIC)
    alone = _without_school([pt])
    assert {w.role for w in alone.wants.values()} == {COPY, DRIVE_THERE, DRIVE_BACK}
    p = run([pt], [school], {school.key: "school"}, now=DEC_14)
    assert {k: w for k, w in p.wants.items() if w.source == pt.key} == alone.wants
    assert [w.role for w in p.wants.values() if w.source == school.key] == [SCHOOL_PICK]
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 14, 45), at(16, 15, 15)) and not p.issues


def test_a_family_event_he_goes_to_in_the_way_counts_too_and_a_declined_one_of_his_doesnt():
    school = fam("s", "School", at(16, 8), at(16, 15))
    fair = fam("f", "Science fair", at(16, 14), at(16, 16), GYM)
    p = run(family=[school, fair], classes={school.key: "school", fair.key: "attend"}, now=DEC_14)
    assert [w.role for w in p.wants.values() if w.source == school.key] == [SCHOOL_DROP] and not p.issues
    assert k(DRIVE_BACK, fair, "back") in p.wants and k(DRIVE_THERE, fair, "there") in p.wants
    no = mine("n", "Offsite", at(16, 7), at(16, 9), CLINIC, partstat="DECLINED")
    p = run([no], [school], {school.key: "school"}, now=DEC_14)
    assert {w.role for w in p.wants.values() if w.source == school.key} == {SCHOOL_DROP, SCHOOL_PICK}


def test_a_family_event_he_attends_with_no_place_is_in_the_way_too():
    """He is taken then, whether or not it says where: only its drives need a place."""
    school = fam("s", "School", at(16, 8), at(16, 15))
    show = fam("f", "Class show", at(16, 14, 30), at(16, 15, 30))
    p = run(family=[school, show], classes={school.key: "school", show.key: "attend"}, now=DEC_14)
    assert [w.role for w in p.wants.values() if w.source == school.key] == [SCHOOL_DROP] and not p.issues
    # One the kids are at without him, or nothing to him, is in no run's way.
    for cls in ("kids", "none"):
        p = run(family=[school, show], classes={school.key: "school", show.key: cls}, now=DEC_14)
        assert {w.role for w in p.wants.values() if w.source == school.key} == {SCHOOL_DROP, SCHOOL_PICK}


@pytest.mark.parametrize("make,end,gone,why", [
    (mine, (9, 0), True, "still on at drop-off"),
    (mine, (7, 50), True, "ends 10 minutes before; the drive from there takes 12"),
    (mine, (6, 0), False, "over in good time"),
    (fam, (9, 0), True, "a Family event he attends, still on at drop-off"),
])
def test_something_that_began_the_day_before_is_in_the_way(make, end, gone, why):
    school = fam("s", "School", at(16, 8), at(16, 15))
    night = make("n", "Sleep study", at(15, 21), at(16, *end), CLINIC)
    family, personal = ([school, night], []) if make is fam else ([school], [night])
    p = run(personal, family, {school.key: "school", night.key: "attend"}, now=DEC_14)
    assert {w.role for w in p.wants.values() if w.source == school.key} == \
        ({SCHOOL_PICK} if gone else {SCHOOL_DROP, SCHOOL_PICK}), why
    assert not p.issues, why


# -- two school runs at different places (0.28.3) ----------------------------------------------------------

def two_schools(second_start=(8, 5), second_end=(16, 0)):
    """One school day at SCHOOL, one at CLINIC, 12 minutes apart by car."""
    a = fam("a", "School", at(16, 8), at(16, 15), SCHOOL)
    b = fam("b", "Preschool", at(16, *second_start), at(16, *second_end), CLINIC)
    return a, b, {a.key: "school", b.key: "school"}


def test_a_second_school_run_he_cant_reach_gives_no_block_and_one_issue():
    a, b, classes = two_schools()
    gym = mine("g", "Training", at(16, 9), at(16, 10), GYM)                  # the neighbouring appointment
    alone = run([gym], [a], classes, now=DEC_14)                             # the day with no second school
    p = run([gym], [a, b], classes, now=DEC_14)
    assert k(SCHOOL_DROP, b, "drop") not in p.wants
    [issue] = p.issues.values()
    assert (issue.key, issue.kind, issue.due) == (f"{RUN_OFF}|{b.key}|drop", RUN_OFF, DEC_14)     # due at once
    assert issue.detail == (
        "I left one school run off your calendar: the drop-off for Preschool on Wed Dec 16 at 8:05 AM. It's too "
        "close to the drop-off for School at 8:00 AM: the drive between them takes 12 minutes, and there are 5 "
        "minutes between.")
    assert "\u2014" not in issue.detail and message_rules.verdict(message_rules.check(issue.detail)) == "pass"
    # Nothing near it knows it was there: the first drop-off and the appointment's drives are as without it.
    for key in (k(SCHOOL_DROP, a, "drop"), k(DRIVE_THERE, gym, "there"), k(DRIVE_BACK, gym, "back")):
        assert p.wants.get(key) == alone.wants.get(key)
    # The pickups are an hour apart: both are his.
    assert {k(SCHOOL_PICK, a, "pick"), k(SCHOOL_PICK, b, "pick")} <= set(p.wants)


def test_the_issue_names_the_moment_of_the_run_it_is_about():
    a, b, classes = two_schools((9, 0), (15, 5))
    p = run(family=[a, b], classes=classes, now=DEC_14)
    assert k(SCHOOL_PICK, b, "pick") not in p.wants and k(SCHOOL_DROP, b, "drop") in p.wants
    assert "the pickup for Preschool on Wed Dec 16 at 3:05 PM" in p.issues[f"{RUN_OFF}|{b.key}|pick"].detail
    # Still said while the school day is on, and not once the run itself is over.
    assert run(family=[a, b], classes=classes, now=at(16, 12)).issues
    assert not run(family=[a, b], classes=classes, now=at(16, 15, 5)).issues


def test_both_runs_left_off_are_both_said():
    a, b, classes = two_schools((8, 5), (15, 5))
    assert set(run(family=[a, b], classes=classes, now=DEC_14).issues) == {
        f"{RUN_OFF}|{b.key}|drop", f"{RUN_OFF}|{b.key}|pick"}


def test_taking_the_first_run_off_by_hand_gives_him_the_second():
    a, b, classes = two_schools()
    p = run(family=[a, b], classes=classes, now=DEC_14, exceptions={(SCHOOL_DROP, "2026-12-16", a.key)})
    assert k(SCHOOL_DROP, a, "drop") not in p.wants and not p.issues
    assert span(p, k(SCHOOL_DROP, b, "drop")) == (at(16, 7, 35), at(16, 8, 35))         # 20 each way, so 30


def test_two_schools_within_reach_or_at_one_place_give_both_runs():
    for start in ((8, 12), (8, 30)):
        a, b, classes = two_schools(start)
        p = run(family=[a, b], classes=classes, now=DEC_14)
        assert {k(SCHOOL_DROP, a, "drop"), k(SCHOOL_DROP, b, "drop")} <= set(p.wants) and not p.issues
    a = fam("a", "School", at(16, 8), at(16, 15), SCHOOL)
    b = fam("b", "Preschool", at(16, 8, 5), at(16, 15, 5), SCHOOL)
    assert not run(family=[a, b], classes={a.key: "school", b.key: "school"}, now=DEC_14).issues


def test_no_time_is_still_said_for_what_isnt_a_school_run():
    first = mine("a", "Checkup", at(16, 9), at(16, 10), CLINIC)
    second = mine("b", "Training", at(16, 10, 10), at(16, 11), GYM)       # 40 minutes away, 10 to get there
    p = run([first, second], now=DEC_14)
    assert [i.kind for i in p.issues.values()] == [IMPOSSIBLE]


# -- an event he asked for on both calendars ---------------------------------------------------------------

@pytest.mark.parametrize("his", [
    mine("u1", "Recital", at(16, 18), at(16, 19), GYM, ext_id="cm" + "b2" * 16),
    mine("u1", "Recital", at(16, 18), at(16, 19), GYM),
])
def test_a_family_event_is_never_left_out_for_looking_like_one_of_his(his):
    """Nothing says two alike are one event, so both are planned. He is busy twice over one time, and the
    drives aren't doubled."""
    recital = fam("hm-" + "a1" * 16, "Recital", at(16, 18), at(16, 19), GYM)
    p = run([his], [recital], {recital.key: "attend"})
    assert span(p, k(ATTEND, recital)) == (at(16, 18), at(16, 19)) and not p.issues
    drives = sorted((w.role, w.start, w.end) for w in p.wants.values() if w.role in (DRIVE_THERE, DRIVE_BACK))
    alone = run([his])
    assert drives == sorted((w.role, w.start, w.end) for w in alone.wants.values()) and len(drives) == 2


# -- rule 8: exceptions ------------------------------------------------------------------------------

def test_exceptions_drop_personal_blocks_but_never_copies():
    kids = fam("k", "Alyssa dentist", at(14, 13), at(14, 14))
    day = "2026-12-14"
    p = run([PT], [kids], {kids.key: "kids"},
            exceptions={(DRIVE_THERE, day, PT.key), (COPY, day, PT.key), (KIDS, day, kids.key),
                        (DRIVE_BACK, "2026-12-15", PT.key)})
    assert k(DRIVE_THERE, PT, "there") not in p.wants
    assert k(KIDS, kids) not in p.wants
    assert k(COPY, PT) in p.wants
    assert k(DRIVE_BACK, PT, "back") in p.wants                    # another day's exception


# -- times across the change from summer time (Nov 1 2026) -------------------------------------------

def test_dst_week_times():
    fri = fam("k1", "Alyssa dentist", at(30, 16, month=10), at(30, 18, month=10))
    mon = fam("k2", "Alyssa dentist", at(2, 16, month=11), at(2, 18, month=11))
    late = mine("late", "Gym", at(1, 1, 30, month=11, fold=1), at(1, 2, 30, month=11), GYM)  # 1:30 AM, the second one
    p = run([late], [fri, mon], {fri.key: "kids", mon.key: "kids"})
    assert span(p, k(KIDS, fri)) == (datetime(2026, 10, 30, 20, tzinfo=UTC), datetime(2026, 10, 30, 21, tzinfo=UTC))
    assert span(p, k(KIDS, mon)) == (datetime(2026, 11, 2, 21, tzinfo=UTC), datetime(2026, 11, 2, 22, tzinfo=UTC))
    there = p.wants[k(DRIVE_THERE, late, "there")]
    assert there.start == datetime(2026, 11, 1, 6, 0, tzinfo=UTC)   # 30 minutes before 6:30 UTC
    assert there.end == datetime(2026, 11, 1, 6, 30, tzinfo=UTC)
    assert there.start.astimezone(Z).strftime("%H:%M %Z") == "01:00 EST"   # the second 1:00 AM, after the change
    assert there.day == "2026-11-01"


# -- rule 9 and his standards ------------------------------------------------------------------------

def _busy_world():
    school = fam("s", "School", at(16, 8), at(16, 15))
    recital = fam("r", "Recital", at(15, 18), at(15, 19), GYM)
    kids = fam("k", "Alyssa haircut", at(14, 13), at(14, 14))
    unk = fam("u", "Lunch thing", at(17, 12), at(17, 13))
    stay = mine("stay", "Stay at Inn", date(2026, 12, 21), date(2026, 12, 23))
    personal = [PT, mine("g", "Gym", at(14, 11, 10), at(14, 12), GYM), stay, mine("x", "Doctor", at(22, 9), at(22, 10)),
                mine("m", "Massage", at(16, 14), at(16, 15), "Somewhere vague"),
                mine("d", "Dentist", at(16, 10), at(16, 11), CLINIC)]
    family = [school, recital, kids, unk]
    classes = {school.key: "school", recital.key: "attend", kids.key: "kids"}
    return personal, family, classes


def test_same_inputs_same_plan_whatever_the_order():
    personal, family, classes = _busy_world()
    first = run(personal, family, classes)
    assert first.wants and first.issues
    rng = random.Random(7)
    for _ in range(10):
        rng.shuffle(personal)
        rng.shuffle(family)
        again = run(personal, family, classes)
        assert again == first
        assert list(again.wants) == list(first.wants) and list(again.issues) == list(first.issues)


def test_every_word_he_can_see_keeps_to_his_standards():
    personal, family, classes = _busy_world()
    p = run(personal, family, classes)
    texts = [i.detail for i in p.issues.values()] + [w.title for w in p.wants.values()]
    assert {i.kind for i in p.issues.values()} == {IMPOSSIBLE, UNPLACED, UNCLASSIFIED}
    for text in texts:
        assert "—" not in text
        assert message_rules.verdict(message_rules.check(text)) == "pass", text


# -- 0.28.1: drives in a tight gap, and the repeated hour --------------------------------------------

NEAR_A = "3 Near Ln, Town, VA"
NEAR_B = "4 Near Ln, Town, VA"


def _run_near(personal, now=NOW, straight=3):
    drives = {frozenset({HOME, NEAR_A}): 7, frozenset({HOME, NEAR_B}): 7, frozenset({NEAR_A, NEAR_B}): straight}
    places = {**PLACES, NEAR_A: NEAR_A, NEAR_B: NEAR_B}
    world = World(list(personal), [], {}, frozenset(), CFG, now, frozenset())
    return plan(world, drive=lambda a, b: drives.get(frozenset({a, b})), place=places.get)


def _drives(p):
    return sorted((w.start, w.end) for w in p.wants.values() if w.role in (DRIVE_THERE, DRIVE_BACK))


def _no_overlap(spans):
    return all(a[1] <= b[0] for a, b in zip(spans, spans[1:]))


@pytest.mark.parametrize("straight", [None, 30])
def test_a_gap_shorter_than_both_rounded_drives_never_overlaps_them(straight):
    # Home and back fits the 14 minutes as found (7 + 7), but each drive rounds up to 15. With no drive straight
    # on that is known (None) or fits (30), he still goes by home (0.28.9), and the drive there is left out.
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 14), at(14, 12), NEAR_B)
    p = _run_near([first, second], straight=straight)
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 14))     # and never runs into the bank
    assert k(DRIVE_THERE, second, "there") not in p.wants      # no room left after the drive back
    assert _no_overlap(_drives(p)), _drives(p)


@pytest.mark.parametrize("straight", [None, 30])
def test_a_drive_there_starts_when_the_drive_back_ends(straight):
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 20), at(14, 12), NEAR_B)
    p = _run_near([first, second], straight=straight)
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))
    assert span(p, k(DRIVE_THERE, second, "there")) == (at(14, 11, 15), at(14, 11, 20))
    assert _no_overlap(_drives(p)), _drives(p)


def _blocks(p):
    return sorted((w.start, w.end) for w in p.wants.values()
                  if w.role in (SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK))


def _apart(p):
    """No two of the day's run and drive blocks overlap, and none is empty."""
    spans = _blocks(p)
    return all(s < e for s, e in spans) and _no_overlap(spans)


def _covered(p, lo, hi):
    """Every minute from lo to hi is under one of the day's run or drive blocks."""
    for s, e in _blocks(p):
        if s <= lo < e:
            lo = e
    return lo >= hi


@pytest.mark.parametrize("minute", range(19, 31))
def test_two_appointments_at_one_place_with_a_tight_gap_leave_nothing_free(minute):
    """10 minutes from home: under 20 he stays; from 20 to 29 the one block fills the gap; from 30 both fit."""
    first = mine("a", "Parent meeting", at(14, 10), at(14, 11), SCHOOL)
    second = mine("b", "Book fair", at(14, 11, minute), at(14, 12), SCHOOL)
    p = run([first, second])
    assert _apart(p) and not p.issues, _blocks(p)
    if minute < 20:
        assert k(DRIVE_BACK, first, "back") not in p.wants and k(DRIVE_THERE, second, "there") not in p.wants
        return
    assert _covered(p, first.end, second.start), _blocks(p)
    if minute < 30:
        assert k(DRIVE_BACK, first, "back") not in p.wants
        assert span(p, k(DRIVE_THERE, second, "there")) == (first.end, second.start)
    else:
        assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))


@pytest.mark.parametrize("home_at,back,there,late", [
    ((8, 21), (11, 8), (11, 21), ()),               # he can go home for it (7 minutes each way): blocks around it
    ((3, 21), (11, 3), (11, 21), ("h",)),           # he can't be home by its start: told
    ((8, 26), (11, 8), (11, 26), ("b",)),           # he can't get to the bank from its end in 7: told
    ((0, 29), None, None, ("h", "b")),              # it fills the gap: no drive block, and neither leg fits
    ((12, 14), (11, 12), (11, 14), ()),             # the drive back, rounded to 15, would run into it: it stops there
])
def test_something_at_home_between_two_stops_is_never_under_a_drive_block(home_at, back, there, late):
    """29 minutes between: he'd go straight on, but goes by home for it; a leg shorter than its drive is said."""
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 29), at(14, 12), NEAR_B)
    home = mine("h", "Plumber", at(14, 11) + timedelta(minutes=home_at[0]), at(14, 11) + timedelta(minutes=home_at[1]),
                HOME)
    p = _run_near([first, second, home])
    assert _apart(p) and not [x for x in _drives(p) if x[0] < home.end and x[1] > home.start], _drives(p)
    assert sorted(p.issues) == sorted(f"{IMPOSSIBLE}|personal|{uid}|" for uid in late)
    assert p.wants.get(k(DRIVE_BACK, first, "back")) is None if back is None else (
        span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, *back)))
    assert p.wants.get(k(DRIVE_THERE, second, "there")) is None if there is None else (
        span(p, k(DRIVE_THERE, second, "there")) == (at(14, *there), second.start))


def _run_blocks(p):
    return {key: (w.cal, w.start, w.end) for key, w in p.wants.items()
            if w.role in (SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK)}


@pytest.mark.parametrize("bank_at", [(11, 29), (11, 50)])          # a tight gap, and one he'd go straight on in
@pytest.mark.parametrize("home_at", [
    ((9, 0), (17, 0)),                                                 # working from home all day
    ((10, 30), (11, 10)),                                              # a contractor there from before the haircut ends
    ((11, 10), (11, 55)),                                              # one there until after the bank starts
    ((11, 0), (12, 0)),                                                # the whole gap and past it
])
def test_something_at_home_over_a_gaps_edge_leaves_the_gap_as_it_is(bank_at, home_at):
    """Review round 1, 2: only something at home wholly inside the gap sends him by home. One that starts before the
    last stop ends or runs past the next one's start leaves the gap as it would be without it: its drive blocks, and
    no issue saying he can't get home for it or on from it."""
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, *bank_at), at(14, 13), NEAR_B)
    home = mine("h", "Working from home", at(14, *home_at[0]), at(14, *home_at[1]), HOME)
    alone, with_it = _run_near([first, second]), _run_near([first, second, home])
    assert _run_blocks(with_it) == _run_blocks(alone) and _run_blocks(alone)
    assert with_it.issues == alone.issues == {}


@pytest.mark.parametrize("home_at", [((9, 0), (17, 0)), ((10, 30), (11, 10)), ((11, 5), (11, 30))])
def test_something_at_home_over_the_edge_of_a_gap_between_two_stops_at_one_place_is_not_said(home_at):
    """Review round 1, 2, at one place: he stays, and something at home spanning the stops says nothing."""
    first = mine("a", "Parent meeting", at(14, 10), at(14, 11), SCHOOL)
    second = mine("b", "Book fair", at(14, 11, 15), at(14, 12), SCHOOL)
    home = mine("h", "Working from home", at(14, *home_at[0]), at(14, *home_at[1]), HOME)
    p = run([first, second, home])
    assert k(DRIVE_BACK, first, "back") not in p.wants and k(DRIVE_THERE, second, "there") not in p.wants
    assert not p.issues


def test_something_at_home_between_two_stops_at_one_place_he_stays_at_is_said():
    first = mine("a", "Parent meeting", at(14, 10), at(14, 11), SCHOOL)
    second = mine("b", "Book fair", at(14, 11, 15), at(14, 12), SCHOOL)
    parcel = mine("h", "Parcel delivery", at(14, 11, 5), at(14, 11, 10), HOME)
    p = run([first, second, parcel])
    assert k(DRIVE_BACK, first, "back") not in p.wants and k(DRIVE_THERE, second, "there") not in p.wants
    assert list(p.issues) == [f"{IMPOSSIBLE}|{parcel.key}"]


def test_a_pickup_keeps_its_gap_when_the_drive_on_from_it_cant_be_made():
    """A 25 minute school day (a tight gap: the pickup's block holds it), then a delivery and PT: neither leg fits."""
    school = fam("s", "School", at(16, 8), at(16, 8, 25))
    parcel = mine("h", "Parcel delivery", at(16, 8, 28), at(16, 8, 40), HOME)
    pt = mine("pt", "PT", at(16, 8, 45), at(16, 9, 30), CLINIC)
    p = run([parcel, pt], [school], {school.key: "school"}, now=DEC_14)
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, 8))
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 8), at(16, 8, 28))
    assert span(p, k(DRIVE_THERE, pt, "there")) == (at(16, 8, 40), at(16, 8, 45))
    assert sorted(p.issues) == sorted([f"{IMPOSSIBLE}|{parcel.key}", f"{IMPOSSIBLE}|{pt.key}"])


@pytest.mark.parametrize("ends", [(8, 25), (8, 30)])
def test_something_at_home_up_to_a_pickup_leaves_its_drive_home(ends):
    """Something at home up to the pickup: its block loses only the way there, the drive home stays, and he is told
    the pickup's own time. One past the pickup is over the gap's edge (review round 1, 2): the gap is as without it,
    one block from the drop-off to the pickup and on home. (plan() gives such a pickup to the other parent.)"""
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 8, 25))
    parcel = mine("h", "Parcel delivery", at(16, 8, 12), at(16, *ends), HOME)
    u = lambda x: x.astimezone(UTC)                                     # noqa: E731
    stops = [sp._Stop(sp.DROP, u(at(16, 8)), u(at(16, 8)), SCHOOL, school, "the school drop-off"),
             sp._Stop(sp.PICK, u(at(16, 8, 25)), u(at(16, 8, 25)), SCHOOL, school, "the school pickup")]
    out = sp.Plan()
    issues = sp._Issues(out, DEC_14, Z)
    sp._chain(stops, issues, HOME, lambda a, b: DRIVES.get(frozenset({a, b})),
              [(u(parcel.start), u(parcel.end), parcel)])
    for stop in stops:
        sp._legs(out, stop, Z)
    if ends > (8, 25):
        assert span(out, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, 8))
        assert span(out, k(SCHOOL_PICK, school, "pick")) == (at(16, 8), at(16, 8, 40))
        assert not out.issues
        return
    assert span(out, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, 8, 12))
    assert span(out, k(SCHOOL_PICK, school, "pick")) == (at(16, *ends), at(16, 8, 40))
    assert [i.detail for i in out.issues.values()] == [
        "No time to get to the school pickup on Wed Dec 16 at 8:25 AM: the drive from home takes 10 minutes, and "
        "there is no time between."]


@pytest.mark.parametrize("late", [0, 5])
def test_legs_keep_a_runs_way_home_and_an_events_drive_back_when_the_way_there_has_no_time(late):
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 15))
    u = lambda x: x.astimezone(UTC)                                     # noqa: E731
    for kind, moment, role in ((sp.DROP, at(16, 8), SCHOOL_DROP), (sp.PICK, at(16, 15), SCHOOL_PICK),
                               (sp.EVENT, at(16, 8), DRIVE_BACK)):
        end = moment + timedelta(minutes=30 if kind == sp.EVENT else 0)
        stop = sp._Stop(kind, u(moment), u(end), SCHOOL, school, "it", there=15, back=15,
                        since=u(moment + timedelta(minutes=late)))
        out = sp.Plan()
        sp._legs(out, stop, Z)
        start = end if kind == sp.EVENT else moment + timedelta(minutes=late)
        assert [(w.role, w.start, w.end) for w in out.wants.values()] == [(role, start, end + timedelta(minutes=15))]


def _minutes(spans):
    out = set()
    for s, e in spans:
        while s < e:
            out.add(s)
            s += timedelta(minutes=1)
    return out


def _main_and_this(personal, family, classes, drive, now=DEC_14):
    """The run and drive blocks (every calendar) of main's planner (the installed release's, from its fixture) and this one."""
    from test_sync_plan_fuzz import _main_planner
    from harness import sync_plan as this
    got = []
    for module in (_main_planner(), this):
        world = module.World(list(personal), list(family), dict(classes), frozenset(), CFG, now, frozenset())
        p = module.plan(world, drive=drive, place=PLACES.get)
        got.append((p, sorted((w.start, w.end) for w in p.wants.values()
                              if w.role in (SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK))))
    return got


def test_a_run_whose_way_there_is_unknown_keeps_its_drive_home_up_to_something_at_home():
    """Review round 1, 1: the drive to the school isn't known, the drive home from it is. In a gap he'd go straight on
    from the drop-off, a delivery at home sends him by home: the drop-off's block is its drive home alone, from the
    drop-off up to the delivery, so nothing main covered shows free, and the unknown drive is still said."""
    school = fam("s", "School", at(16, 8), at(16, 15))
    parcel = mine("h", "Parcel delivery", at(16, 8, 35), at(16, 8, 40), HOME)
    pt = mine("pt", "PT", at(16, 8, 55), at(16, 9, 30), CLINIC)
    one_way = {(SCHOOL, HOME): 30, (HOME, CLINIC): 30, (CLINIC, HOME): 30, (SCHOOL, CLINIC): 20,
               (CLINIC, SCHOOL): 20}
    drive = lambda a, b: one_way.get((a, b))                            # noqa: E731
    (_, then), (p, now) = _main_and_this([parcel, pt], [school], {school.key: "school"}, drive)
    home = [(parcel.start.astimezone(UTC), parcel.end.astimezone(UTC))]
    assert not _minutes(then) - _minutes(now + home), (then, now)
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(16, 8), at(16, 8, 35))
    assert span(p, k(DRIVE_THERE, pt, "there")) == (at(16, 8, 40), at(16, 8, 55))
    assert f"{UNPLACED}|{school.key}" in p.issues                      # no way to the school yet: said
    assert f"{IMPOSSIBLE}|{pt.key}" in p.issues                         # 15 minutes from the delivery, the drive is 30


@pytest.mark.parametrize("pickup", [False, True])
def test_a_run_its_way_there_cant_be_made_keeps_its_drive_home_up_to_something_at_home(pickup):
    """Review round 1, 1, at _chain: the run can't be reached from the stop before it (plan() gives such a run to the
    other parent, so this calls _chain itself). Its drive home is drawn alone, from its moment up to the delivery."""
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 8))
    gym = mine("g", "Gym", at(16, 7), at(16, 7, 55), GYM)
    parcel = mine("h", "Parcel delivery", at(16, 8, 35), at(16, 8, 40), HOME)
    pt = mine("pt", "PT", at(16, 8, 55), at(16, 9, 30), CLINIC)
    drives = {**DRIVES, frozenset({GYM, SCHOOL}): 30, frozenset({SCHOOL, HOME}): 30, frozenset({HOME, CLINIC}): 30,
              frozenset({SCHOOL, CLINIC}): 20}
    u = lambda x: x.astimezone(UTC)                                     # noqa: E731
    kind, role, leg, what = ((sp.PICK, SCHOOL_PICK, "pick", "the school pickup") if pickup
                             else (sp.DROP, SCHOOL_DROP, "drop", "the school drop-off"))
    stops = [sp._Stop(sp.EVENT, u(gym.start), u(gym.end), GYM, gym, "Gym"),
             sp._Stop(kind, u(at(16, 8)), u(at(16, 8)), SCHOOL, school, what),
             sp._Stop(sp.EVENT, u(pt.start), u(pt.end), CLINIC, pt, "PT")]
    out = sp.Plan()
    sp._chain(stops, sp._Issues(out, DEC_14, Z), HOME, lambda a, b: drives.get(frozenset({a, b})),
              [(u(parcel.start), u(parcel.end), parcel)])
    for stop in stops:
        sp._legs(out, stop, Z)
    assert stops[1].there == sp._FAIL
    assert span(out, k(role, school, leg)) == (at(16, 8), at(16, 8, 35))
    assert f"{IMPOSSIBLE}|{school.key}" in out.issues                  # the 5 minutes from the gym: said


def _chained(stops, at_home=(), drive=None):
    """_chain then _legs over the given stops, as plan() does for a day: (the plan, the stops)."""
    from harness import sync_plan as sp
    u = lambda x: x.astimezone(UTC)                                     # noqa: E731
    out = sp.Plan()
    sp._chain(stops, sp._Issues(out, DEC_14, Z), HOME, drive or (lambda a, b: DRIVES.get(frozenset({a, b}))),
              [(u(h.start), u(h.end), h) for h in at_home])
    for stop in stops:
        sp._legs(out, stop, Z)
    return out


def _stop(kind, src, start, end, place, what, **kw):
    from harness import sync_plan as sp
    return sp._Stop(kind, start.astimezone(UTC), end.astimezone(UTC), place, src, what, **kw)


@pytest.mark.parametrize("ends,then", [((8, 0), "alone"), ((8, 0), "stays"), ((8, 5), "alone")])
def test_chain_a_drop_off_with_something_at_home_up_to_or_past_it(ends, then):
    """Review round 1, 3. Gym 7:00 to 7:20, then the drop-off at 8:00 (40 between: tight, 25 home and 10 out, 15 on).
    Something at home from 7:45 up to the drop-off: the drop block runs from the drop-off to it plus its drive back,
    rounded, and there is none when that is nothing (he stays for the pickup at 8:10); he is told the drop-off's own
    time. One past the drop-off is over the gap's edge (round 1, 2): the gap is as without it, one block, no issue."""
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 8, 10))
    gym = mine("g", "Gym", at(16, 7), at(16, 7, 20), GYM)
    parcel = mine("h", "Parcel delivery", at(16, 7, 45), at(16, *ends), HOME)
    drives = {**DRIVES, frozenset({GYM, SCHOOL}): 15}
    stops = [_stop(sp.EVENT, gym, gym.start, gym.end, GYM, "Gym"),
             _stop(sp.DROP, school, at(16, 8), at(16, 8), SCHOOL, "the school drop-off")]
    if then == "stays":
        stops.append(_stop(sp.PICK, school, at(16, 8, 10), at(16, 8, 10), SCHOOL, "the school pickup"))
    p = _chained(stops, [parcel], lambda a, b: drives.get(frozenset({a, b})))
    drop = k(SCHOOL_DROP, school, "drop")
    assert all(w.start < w.end for w in p.wants.values())
    if ends > (8, 0):
        assert k(DRIVE_BACK, gym, "back") not in p.wants
        assert span(p, drop) == (at(16, 7, 20), at(16, 8, 15))
        assert not p.issues
        return
    assert span(p, k(DRIVE_BACK, gym, "back")) == (at(16, 7, 20), at(16, 7, 45))
    if then == "stays":
        assert drop not in p.wants                                     # from 8:00 to 8:00 plus nothing: no block
    else:
        assert span(p, drop) == (at(16, 8), at(16, 8, 15))              # the drive back, 10, rounded to 15
    assert [i.detail for i in p.issues.values()] == [
        "No time to get to the school drop-off on Wed Dec 16 at 8:00 AM: the drive from home takes 10 minutes, and "
        "there is no time between."]


@pytest.mark.parametrize("late,block", [(0, (0, 15)), (5, (5, 15)), (15, None), (20, None)])
def test_legs_a_drop_off_whose_way_there_starts_at_or_after_it(late, block):
    """Review round 1, 3, at _legs: a drop block runs from the later of the drop-off and the moment its way there may
    start to the drop-off plus its drive back; none when that span is empty."""
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 15))
    out = sp.Plan()
    sp._legs(out, _stop(sp.DROP, school, at(16, 8), at(16, 8), SCHOOL, "the school drop-off", there=15, back=15,
                        since=(at(16, 8) + timedelta(minutes=late)).astimezone(UTC)), Z)
    got = [(w.start, w.end) for w in out.wants.values()]
    assert got == ([] if block is None else [tuple(at(16, 8) + timedelta(minutes=m) for m in block)])


def test_legs_never_write_a_block_that_starts_at_or_after_its_end():
    """Review round 1, 3: whatever a stop's drives, floor, start of its way there and cap, put() writes no block whose
    start is at or after its end."""
    import itertools
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 15))
    base = at(16, 8)
    moments = [None] + [(base + timedelta(minutes=m)).astimezone(UTC) for m in (-40, -15, -5, 0, 5, 15, 40)]
    written = 0
    for kind, length in ((sp.EVENT, 30), (sp.DROP, 0), (sp.PICK, 0)):
        for there, back, floor, since, cap in itertools.product((sp._FAIL, 0, 15, 30), (sp._FAIL, 0, 15, 30),
                                                                 moments, moments, moments):
            out = sp.Plan()
            sp._legs(out, _stop(kind, school, base, base + timedelta(minutes=length), SCHOOL, "it", there=there,
                                back=back, floor=floor, since=since, cap=cap), Z)
            bad = [(w.role, w.start, w.end) for w in out.wants.values() if not w.start < w.end]
            assert not bad, (kind, there, back, floor, since, cap, bad)
            written += len(out.wants)
    assert written > 1000


def test_chain_a_tight_gap_into_a_pickup_whose_drive_home_is_unknown():
    """Review round 1, 4. PT to 2:25, the pickup at 3:00: 35 between holds the round trip (20 home, 10 out) but not
    its blocks (30 + 15), so he goes straight on (12): the pickup block is the whole gap, though its drive home isn't
    known, and that is said."""
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 15))
    pt = mine("pt", "PT", at(16, 14), at(16, 14, 25), CLINIC)
    one_way = {(HOME, CLINIC): 20, (CLINIC, HOME): 20, (HOME, SCHOOL): 10, (CLINIC, SCHOOL): 12}
    stops = [_stop(sp.EVENT, pt, pt.start, pt.end, CLINIC, "PT"),
             _stop(sp.PICK, school, at(16, 15), at(16, 15), SCHOOL, "the school pickup")]
    p = _chained(stops, drive=lambda a, b: one_way.get((a, b)))
    assert k(DRIVE_BACK, pt, "back") not in p.wants
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (pt.end, at(16, 15)) == (at(16, 14, 25), at(16, 15))
    assert [(i.kind, i.detail) for i in p.issues.values()] == [
        (UNPLACED, "No drive time for the school pickup on Wed Dec 16 at 8:00 AM: the drive time isn't known yet.")]


@pytest.mark.parametrize("parcel_at,said", [
    (((11, 3), (11, 10)), {"h": "No time to get home for Parcel delivery on Mon Dec 14 at 11:03 AM: the drive from "
                                "Haircut takes 7 minutes, and there are 3 minutes between."}),
    (((11, 8), (11, 25)), {"b": "No time to get to Bank on Mon Dec 14 at 11:29 AM: the drive from home takes 7 "
                                "minutes, and there are 4 minutes between."}),
    (((11, 2), (11, 27)), {"h": "No time to get home for Parcel delivery on Mon Dec 14 at 11:02 AM: the drive from "
                                "Haircut takes 7 minutes, and there are 2 minutes between.",
                           "b": "No time to get to Bank on Mon Dec 14 at 11:29 AM: the drive from home takes 7 "
                                "minutes, and there are 2 minutes between."}),
    (((11, 0), (11, 29)), {"h": "No time to get home for Parcel delivery on Mon Dec 14 at 11:00 AM: the drive from "
                                "Haircut takes 7 minutes, and there is no time between.",
                           "b": "No time to get to Bank on Mon Dec 14 at 11:29 AM: the drive from home takes 7 "
                                "minutes, and there is no time between."}),
    (((11, 7), (11, 22)), {}),                                         # 7 and 7: both legs made, nothing said
])
def test_chain_every_leg_he_cant_make_for_something_at_home_is_said(parcel_at, said):
    """Review round 1, 5: in the at-home split each leg shorter than its drive raises its own issue, either or both."""
    from harness import sync_plan as sp
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 29), at(14, 12), NEAR_B)
    parcel = mine("h", "Parcel delivery", at(14, *parcel_at[0]), at(14, *parcel_at[1]), HOME)
    drives = {frozenset({HOME, NEAR_A}): 7, frozenset({HOME, NEAR_B}): 7, frozenset({NEAR_A, NEAR_B}): 3}
    stops = [_stop(sp.EVENT, first, first.start, first.end, NEAR_A, "Haircut"),
             _stop(sp.EVENT, second, second.start, second.end, NEAR_B, "Bank")]
    p = _chained(stops, [parcel], lambda a, b: drives.get(frozenset({a, b})))
    assert {key: i.detail for key, i in p.issues.items()} == {f"{IMPOSSIBLE}|personal|{uid}|": d
                                                               for uid, d in said.items()}


def test_chain_something_at_home_between_two_stops_he_stays_at_is_said():
    """Review round 1, 5, at one place: the round trip home doesn't fit, and that is said."""
    from harness import sync_plan as sp
    first = mine("a", "Parent meeting", at(14, 10), at(14, 11), SCHOOL)
    second = mine("b", "Book fair", at(14, 11, 15), at(14, 12), SCHOOL)
    parcel = mine("h", "Parcel delivery", at(14, 11, 5), at(14, 11, 10), HOME)
    stops = [_stop(sp.EVENT, first, first.start, first.end, SCHOOL, "Parent meeting"),
             _stop(sp.EVENT, second, second.start, second.end, SCHOOL, "Book fair")]
    p = _chained(stops, [parcel])
    assert [(i.kind, i.detail) for i in p.issues.values()] == [
        (IMPOSSIBLE, "No time to get home for Parcel delivery on Mon Dec 14 at 11:05 AM: the drive home from Parent "
                     "meeting and back to Book fair takes 20 minutes, and there are 15 minutes between.")]


SUNDAY_NIGHT = Cfg(name="Dane", tz=TZ, home=HOME, work_days=frozenset({6}), work_start=time(0),
                   work_end=time(1, 30), school_place=SCHOOL)


def test_an_event_from_1_to_2_am_on_the_fall_back_night_is_compared_in_utc():
    # 1 to 2 AM after the change (1:00 EST is 6:00 UTC): wholly after work ends at 1:30 EDT (5:30 UTC).
    # By wall clock 1:00 is before 1:30, so a block from 6:00 to 5:30 UTC would be planned.
    second = fam("k2", "Alyssa sleepover", at(1, 1, month=11, fold=1), at(1, 2, month=11))
    # 1 to 2 AM read from the first 1:00 (EDT, 5:00 UTC): its first half hour is in work hours.
    first = fam("k1", "Alyssa sleepover", at(1, 1, month=11), at(1, 2, month=11))
    p = run(family=[second, first], classes={second.key: "kids", first.key: "kids"}, cfg=SUNDAY_NIGHT)
    assert k(KIDS, second) not in p.wants
    assert span(p, k(KIDS, first)) == (datetime(2026, 11, 1, 5, tzinfo=UTC), datetime(2026, 11, 1, 5, 30, tzinfo=UTC))
    for w in p.wants.values():
        assert w.end > w.start


def test_an_event_ending_in_the_repeated_hour_counts_as_after_its_start():
    # 1:30 EDT to 1:15 EST is 45 minutes, though 1:15 reads before 1:30 on the clock.
    party = fam("a1", "School party", at(1, 1, 30, month=11), at(1, 1, 15, month=11, fold=1))
    p = run(family=[party], classes={party.key: "attend"})
    assert span(p, k(ATTEND, party)) == (datetime(2026, 11, 1, 5, 30, tzinfo=UTC),
                                        datetime(2026, 11, 1, 6, 15, tzinfo=UTC))


def test_unreadable_sources_are_held_with_no_want():
    kids = fam("k", "Alyssa haircut", at(14, 13), at(14, 14))
    world = World([PT], [kids], {kids.key: "kids"}, frozenset(), CFG, NOW, frozenset(),
                  held=frozenset({"family|k", "personal|pt"}))
    p = plan(world, drive=lambda a, b: DRIVES.get(frozenset({a, b})), place=PLACES.get)
    assert p.held == frozenset({"family|k", "personal|pt"})
    assert not [w for w in p.wants.values() if w.source in (kids.key, PT.key)]
    assert p.holds(kids.key) and p.holds(PT.key) and not p.holds("family|other|")

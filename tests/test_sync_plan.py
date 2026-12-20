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
    assert not [w for w in p.wants.values() if w.source in (doctor.key, school.key)]
    assert k(KIDS, kids) in p.wants                              # she's still out
    assert k(DRIVE_THERE, after, "there") in p.wants
    assert not p.issues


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
        assert (got.cal, got.title, got.day, got.source) == (PERSONAL, "Busy (watching kids)", "2026-12-14", src.key)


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
    assert (w.title, w.start, w.end) == ("Maybe busy (family)", at(14, 12), at(14, 13))
    issue = p.issues[f"{UNCLASSIFIED}|{lunch.key}"]
    assert issue.due == at(14, 12)
    assert issue.detail == "Lunch thing on Mon Dec 14 at 12:00 PM isn't sorted yet, so it shows as maybe busy."
    assert len(p.issues) == 1


# -- rules 3 and 5: attend and drives ----------------------------------------------------------------

def test_attend_gets_block_and_drives():
    recital = fam("r", "Recital", at(15, 18), at(15, 19), GYM)
    p = run(family=[recital], classes={recital.key: "attend"})
    assert span(p, k(ATTEND, recital)) == (at(15, 18), at(15, 19))
    assert p.wants[k(ATTEND, recital)].title == "Busy (family)"
    assert span(p, k(DRIVE_THERE, recital, "there")) == (at(15, 17, 30), at(15, 18))   # 25 rounds to 30
    assert span(p, k(DRIVE_BACK, recital, "back")) == (at(15, 19), at(15, 19, 30))
    assert p.wants[k(DRIVE_THERE, recital, "there")].title == "Busy (drive there)"
    assert p.wants[k(DRIVE_BACK, recital, "back")].title == "Busy (drive back)"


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
    """0.28.8: going home is chosen on the rounded drives, the ones the blocks show. 45 minutes hold the round
    trip as found (20 + 25) but not its blocks (30 + 30), so he goes straight on. He is out for the whole gap,
    so the one block fills it, from the end of PT to the start of the gym: no minute between the two shows free
    (the two blocks filled it before), and the block overlaps neither stop."""
    gym = mine("g", "Gym", at(14, 11, minute), at(14, 12, 30), GYM)
    p = run([PT, gym])
    assert k(DRIVE_BACK, PT, "back") not in p.wants                # his way on is the gym's drive there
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
    assert p.wants[k(SCHOOL_DROP, school, "drop")].title == "Busy (school drop-off)"
    assert p.wants[k(SCHOOL_PICK, school, "pick")].title == "Busy (school pickup)"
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
    # 30 between: a round trip home takes exactly that as found (10 + 20), but its two blocks take 45 (15 + 30).
    # 0.28.8: he goes straight on, so the block ends at the school and the drive to the clinic fills the whole
    # half hour from there: nothing between the school and the clinic shows free.
    tight = mine("pt", "PT", at(16, 8, 30), at(16, 9, 30), CLINIC)
    p = run([tight], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 7, 45), at(16, 8))
    assert span(p, k(DRIVE_THERE, tight, "there")) == (at(16, 8), at(16, 8, 30))
    # 45 between: both blocks fit exactly, so he goes home first.
    fits = mine("pt", "PT", at(16, 8, 45), at(16, 9, 30), CLINIC)
    p = run([fits], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 7, 45), at(16, 8, 15))
    assert span(p, k(DRIVE_THERE, fits, "there")) == (at(16, 8, 15), at(16, 8, 45))
    # 20 between: straight on, so the block ends at the school and his own drive starts no earlier.
    soon = mine("pt", "PT", at(16, 8, 20), at(16, 9, 30), CLINIC)
    p = run([soon], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 7, 45), at(16, 8))
    assert span(p, k(DRIVE_THERE, soon, "there")) == (at(16, 8, 5), at(16, 8, 20))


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


def test_a_drop_off_with_no_drive_there_is_the_drive_home_alone_or_no_block():
    """He is at the school already (a meeting there that ends just before the day starts), so there is no drive
    to the drop-off. With a drive home after, the block is that drive alone. With none (he goes straight on) or
    none known yet, start and end are one moment and no block is made: never an empty one."""
    school = fam("s", "School", at(16, 8), at(16, 15))
    drop, classes = k(SCHOOL_DROP, school, "drop"), {school.key: "school"}
    there = mine("m", "Parent meeting", at(16, 7), at(16, 7, 50), SCHOOL)
    p = run([there], [school], classes, now=DEC_14)
    assert span(p, drop) == (at(16, 8), at(16, 8, 15)) and not p.issues          # the drive home alone
    assert k(DRIVE_BACK, there, "back") not in p.wants                           # he stays for the drop-off
    soon = mine("pt", "PT", at(16, 8, 20), at(16, 9, 30), CLINIC)
    p = run([there, soon], [school], classes, now=DEC_14)
    assert drop not in p.wants and not p.issues                                  # straight on: nothing to block
    assert span(p, k(DRIVE_THERE, soon, "there")) == (at(16, 8, 5), at(16, 8, 20))
    off = frozenset({(SCHOOL_PICK, "2026-12-16", school.key)})                   # the drop-off is the last stop
    world = World([there], [school], classes, off, CFG, DEC_14)
    p = plan(world, place=PLACES.get,
             drive=lambda a, b: None if (a, b) == (SCHOOL, HOME) else DRIVES.get(frozenset({a, b})))
    assert drop not in p.wants and f"{UNPLACED}|{school.key}" in p.issues        # no way home known: said, no block
    assert all(w.end > w.start for w in p.wants.values())


def _runs_and_drives(p):
    return sorted((w.start, w.end, w.title) for w in p.wants.values()
                  if w.role in (SCHOOL_DROP, SCHOOL_PICK, DRIVE_THERE, DRIVE_BACK))


def _apart(p):
    """No two of the day's run and drive blocks overlap, and none is empty."""
    spans = _runs_and_drives(p)
    return all(a[0] < a[1] for a in spans) and all(a[1] <= b[0] for a, b in zip(spans, spans[1:]))


def _covered(p, lo, hi):
    """Every minute from lo to hi is under one of the day's run or drive blocks."""
    at_ = lo
    for s, e, _ in _runs_and_drives(p):
        if s <= at_ < e:
            at_ = e
    return at_ >= hi


@pytest.mark.parametrize("second_start", [(8, 12), (8, 20), (8, 30), (8, 44), (8, 45), (9, 0)])
def test_two_schools_in_reach_give_runs_that_never_overlap(second_start):
    a, b, classes = two_schools(second_start)
    p = run(family=[a, b], classes=classes, now=DEC_14)
    assert {k(SCHOOL_DROP, a, "drop"), k(SCHOOL_DROP, b, "drop"), k(SCHOOL_PICK, a, "pick"),
            k(SCHOOL_PICK, b, "pick")} <= set(p.wants) and not p.issues
    assert _apart(p), _runs_and_drives(p)
    # The first drop-off's drive home is shown only when both it and the drive out to the second fit (15 + 30).
    home_first = second_start >= (8, 45)
    assert span(p, k(SCHOOL_DROP, a, "drop")) == (at(16, 7, 45), at(16, 8, 15) if home_first else at(16, 8))


@pytest.mark.parametrize("minutes,drop_end,pick_start", [
    (15, (8, 0), (8, 15)),            # shorter than the round trip (10 + 10): he stays, no drive between
    (25, (8, 0), (8, 0)),             # holds the round trip as found, not its two blocks (15 + 15): he goes home
                                      # and back, and the pickup's block fills the whole gap (0.28.8)
    (30, (8, 15), (8, 15)),           # both blocks fit exactly: home and back, end to start
    (40, (8, 15), (8, 25)),
])
def test_a_school_event_shorter_than_the_round_trip_never_overlaps_its_two_runs(minutes, drop_end, pick_start):
    school = fam("s", "School", at(16, 8), at(16, 8) + timedelta(minutes=minutes))
    p = run(family=[school], classes={school.key: "school"}, now=DEC_14)
    end = at(16, 8) + timedelta(minutes=minutes)
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, *drop_end))
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, *pick_start), end + timedelta(minutes=15))
    assert _apart(p) and not p.issues, _runs_and_drives(p)
    if 20 <= minutes < 30:                                         # one block, not two: nothing in between is free
        assert _covered(p, at(16, 8), end), _runs_and_drives(p)


@pytest.mark.parametrize("minute", [5, 10, 12, 20, 30])
def test_an_event_at_home_right_after_drop_off_adds_no_block_and_overlaps_none(minute):
    """Home is no stop: an event there starts no drive, so the drop-off keeps its drive home and the day's
    blocks are the two runs alone, apart from each other."""
    school = fam("s", "School", at(16, 8), at(16, 15))
    home = mine("h", "Repair visit", at(16, 8, minute), at(16, 9), HOME)
    p = run([home], [school], {school.key: "school"}, now=DEC_14)
    assert [x[:2] for x in _runs_and_drives(p)] == [(at(16, 7, 45), at(16, 8, 15)), (at(16, 14, 45), at(16, 15, 15))]
    assert _apart(p) and not p.issues


def test_an_event_at_another_place_right_after_drop_off_never_overlaps_the_drop_off():
    school = fam("s", "School", at(16, 8), at(16, 15))
    for minute in range(12, 61, 3):                                # from the drive straight on up to an hour after
        pt = mine("pt", "PT", at(16, 8) + timedelta(minutes=minute), at(16, 10), CLINIC)
        p = run([pt], [school], {school.key: "school"}, now=DEC_14)
        assert k(SCHOOL_DROP, school, "drop") in p.wants and k(DRIVE_THERE, pt, "there") in p.wants, minute
        assert _apart(p) and not p.issues, (minute, _runs_and_drives(p))
        # Straight on is 12 minutes (15 shown), from home 20 (30 shown), the round trip 30 as found, 45 as blocks.
        # 0.28.8: from 30 to 44 minutes he goes straight on and the block fills the whole stretch from the school.
        there = p.wants[k(DRIVE_THERE, pt, "there")]
        want = 30 if minute >= 45 else minute if minute >= 30 else min(15, minute)
        assert there.end - there.start == timedelta(minutes=want), minute
        if 30 <= minute < 45:
            assert span(p, k(SCHOOL_DROP, school, "drop"))[1] == at(16, 8) == there.start, minute


def test_school_pickup_from_his_last_stop():
    school = fam("s", "School", at(16, 8), at(16, 15))
    pt = mine("pt", "PT", at(16, 14), at(16, 14, 40), CLINIC)
    p = run([pt], [school], {school.key: "school"}, now=DEC_14)
    # 20 minutes after PT; home and back to school would take 30: straight on, 12 rounds to 15.
    assert k(DRIVE_BACK, pt, "back") not in p.wants
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 14, 45), at(16, 15, 15))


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
    # on that is known (None) or that fits (30), he still goes by home, and the drive there is left out.
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 14), at(14, 12), NEAR_B)
    p = _run_near([first, second], straight=straight)
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))
    assert k(DRIVE_THERE, second, "there") not in p.wants      # no room left after the drive back
    assert _no_overlap(_drives(p)), _drives(p)
    assert not [i for i in p.issues if i.startswith((IMPOSSIBLE, UNPLACED))]   # it fits as found: nothing to say


@pytest.mark.parametrize("straight", [None, 30])
def test_a_drive_there_starts_when_the_drive_back_ends(straight):
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 20), at(14, 12), NEAR_B)
    p = _run_near([first, second], straight=straight)
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))
    assert span(p, k(DRIVE_THERE, second, "there")) == (at(14, 11, 15), at(14, 11, 20))
    assert _no_overlap(_drives(p)), _drives(p)
    assert not [i for i in p.issues if i.startswith((IMPOSSIBLE, UNPLACED))]


@pytest.mark.parametrize("minute,there", [(14, (at(14, 11), at(14, 11, 14))), (20, (at(14, 11), at(14, 11, 20))),
                                          (29, (at(14, 11), at(14, 11, 29)))])
def test_in_a_tight_gap_with_a_drive_straight_on_that_fits_he_goes_straight_on(minute, there):
    """0.28.8: the same gaps with the 3 minute drive between the two places known. Home and back fits as found,
    its two blocks (15 + 15) don't, so he goes straight on: one drive there that fills the whole gap from the first
    stop's end to the second's start, so no minute between them shows free, and no drive back."""
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, minute), at(14, 12), NEAR_B)
    p = _run_near([first, second])
    assert k(DRIVE_BACK, first, "back") not in p.wants
    assert span(p, k(DRIVE_THERE, second, "there")) == there
    assert _no_overlap(_drives(p)) and not p.issues, _drives(p)


def test_a_gap_that_holds_both_rounded_drives_still_goes_by_home():
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 30), at(14, 12), NEAR_B)
    p = _run_near([first, second])
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))
    assert span(p, k(DRIVE_THERE, second, "there")) == (at(14, 11, 15), at(14, 11, 30))


@pytest.mark.parametrize("minute", range(19, 31))
def test_two_appointments_at_one_place_with_a_tight_gap_leave_nothing_free(minute):
    """0.28.8, after review: two appointments at the school's address (10 minutes from home each way). Under the round
    trip as found (20 minutes) he stays, with no drive. From 20 to 29 minutes he goes home and back, which its two
    blocks (15 + 15) can't show, so the one drive block fills the gap: no minute he is out for shows free. From 30
    both blocks fit."""
    first = mine("a", "Parent meeting", at(14, 10), at(14, 11), SCHOOL)
    second = mine("b", "Book fair", at(14, 11, minute), at(14, 12), SCHOOL)
    p = run([first, second])
    assert _apart(p) and not p.issues, _runs_and_drives(p)
    if minute < 20:
        assert k(DRIVE_BACK, first, "back") not in p.wants and k(DRIVE_THERE, second, "there") not in p.wants
        return
    assert _covered(p, first.end, second.start), _runs_and_drives(p)
    if minute < 30:
        assert k(DRIVE_BACK, first, "back") not in p.wants
        assert span(p, k(DRIVE_THERE, second, "there")) == (first.end, second.start)
    else:
        assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))
        assert span(p, k(DRIVE_THERE, second, "there")) == (at(14, 11, minute - 15), second.start)


def test_a_straight_on_block_is_exactly_the_gap_to_the_second():
    """The one block runs from the first stop's end to the second's start, to the second, whatever the seconds."""
    first = mine("a", "Haircut", at(14, 10), at(14, 11) + timedelta(seconds=30), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 20) + timedelta(seconds=10), at(14, 12), NEAR_B)
    p = _run_near([first, second])
    assert span(p, k(DRIVE_THERE, second, "there")) == (first.end, second.start)
    assert k(DRIVE_BACK, first, "back") not in p.wants


@pytest.mark.parametrize("home_at,back,there,late", [
    ((8, 21), (11, 8), (11, 21), ()),               # he can go home for it (7 minutes each way): blocks fitted around it
    ((3, 21), (11, 3), (11, 21), ("h",)),           # he can't be home by its start: the drive back stops there, he is told
    ((8, 26), (11, 8), (11, 26), ("b",)),           # he can't get to the bank from its end in 7: he is told
    ((0, 29), None, None, ("h", "b")),              # it fills the gap: no drive block at all, and neither leg fits
    ((12, 14), (11, 12), (11, 14), ()),             # the drive back, rounded to 15, would run into it: it stops at its start
])
def test_something_at_home_between_two_stops_is_never_under_a_drive_block(home_at, back, there, late):
    """0.28.8, after review: 7 minute drives home and out and 3 between the two places, 29 minutes between the stops:
    with nothing at home he goes straight on. With something at home in the gap he goes by home, whether he can
    make it or not, and no drive block goes over it. A leg with less time than its 7 minute drive is never silent:
    he can't be home in time for the plumber ("h"), or can't get to the bank ("b"), and is told."""
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 29), at(14, 12), NEAR_B)
    home = mine("h", "Plumber", at(14, 11) + timedelta(minutes=home_at[0]), at(14, 11) + timedelta(minutes=home_at[1]),
                HOME)
    p = _run_near([first, second, home])
    blocks = _drives(p)
    assert _no_overlap(blocks) and all(s < e for s, e in blocks), blocks
    assert not [x for x in blocks if x[0] < home.end and x[1] > home.start], blocks
    assert sorted(p.issues) == sorted(f"{IMPOSSIBLE}|personal|{uid}|" for uid in late)
    got_back = span(p, k(DRIVE_BACK, first, "back")) if k(DRIVE_BACK, first, "back") in p.wants else None
    got_there = span(p, k(DRIVE_THERE, second, "there")) if k(DRIVE_THERE, second, "there") in p.wants else None
    assert got_back == ((at(14, 11), at(14, *back)) if back else None)
    assert got_there == ((at(14, *there), second.start) if there else None)


def test_something_at_home_between_a_drop_off_and_a_pickup_close_together_is_never_under_a_run():
    """The school day of 25 minutes again, with a parcel at home from 8:08 to 8:13 (in time for the pickup, 10
    minutes away): the drop-off's drive home stops when it begins, the pickup's block starts when it ends. The
    drive home from the school takes 10 minutes and he has 8: he can't be home for it, and is told."""
    school = fam("s", "School", at(16, 8), at(16, 8, 25))
    parcel = mine("h", "Parcel delivery", at(16, 8, 8), at(16, 8, 13), HOME)
    p = run([parcel], [school], {school.key: "school"}, now=DEC_14)
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, 8, 8))
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 8, 13), at(16, 8, 40))
    assert _apart(p)
    assert list(p.issues) == [f"{IMPOSSIBLE}|{parcel.key}"]
    assert p.issues[f"{IMPOSSIBLE}|{parcel.key}"].detail == (
        "No time to get home for Parcel delivery on Wed Dec 16 at 8:08 AM: the drive from the school drop-off "
        "takes 10 minutes, and there are 8 minutes between.")



def test_something_at_home_between_two_stops_at_one_place_he_stays_at_is_said():
    """Two appointments at the school's address 15 minutes apart, under the 20 minute round trip home: he stays, with
    no drive block, and the delivery at home between them is left clear. He can't be home for it, and is told."""
    first = mine("a", "Parent meeting", at(14, 10), at(14, 11), SCHOOL)
    second = mine("b", "Book fair", at(14, 11, 15), at(14, 12), SCHOOL)
    parcel = mine("h", "Parcel delivery", at(14, 11, 5), at(14, 11, 10), HOME)
    p = run([first, second, parcel])
    assert k(DRIVE_BACK, first, "back") not in p.wants and k(DRIVE_THERE, second, "there") not in p.wants
    assert list(p.issues) == [f"{IMPOSSIBLE}|{parcel.key}"]
    assert p.issues[f"{IMPOSSIBLE}|{parcel.key}"].detail == (
        "No time to get home for Parcel delivery on Mon Dec 14 at 11:05 AM: the drive home from Parent meeting and "
        "back to Book fair takes 20 minutes, and there are 15 minutes between.")


def test_a_pickup_keeps_its_gap_when_the_drive_on_from_it_cant_be_made():
    """Three stops: a school day of 25 minutes (a tight gap at one place: the pickup's block holds all of it), then
    a delivery at home from 8:28 to 8:40 and a class at the clinic at 8:45. Neither leg by home fits (3 minutes for
    the 10 minute drive home, 5 for the 20 minute drive on): he is told of both, no block goes over the delivery,
    and the school day's gap stays covered."""
    school = fam("s", "School", at(16, 8), at(16, 8, 25))
    parcel = mine("h", "Parcel delivery", at(16, 8, 28), at(16, 8, 40), HOME)
    pt = mine("pt", "PT", at(16, 8, 45), at(16, 9, 30), CLINIC)
    p = run([parcel, pt], [school], {school.key: "school"}, now=DEC_14)
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, 8))
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 8), at(16, 8, 28))
    assert span(p, k(DRIVE_THERE, pt, "there")) == (at(16, 8, 40), at(16, 8, 45))
    assert _covered(p, at(16, 8), at(16, 8, 25)) and _apart(p), _runs_and_drives(p)
    assert not [x for x in _runs_and_drives(p) if x[0] < parcel.end and x[1] > parcel.start]
    assert sorted(p.issues) == sorted([f"{IMPOSSIBLE}|{parcel.key}", f"{IMPOSSIBLE}|{pt.key}"])
    assert p.issues[f"{IMPOSSIBLE}|{pt.key}"].detail == (
        "No time to get to PT on Wed Dec 16 at 8:45 AM: the drive from home takes 20 minutes, and there are 5 "
        "minutes between.")


def test_something_at_home_running_past_the_next_stops_start_gets_no_block_over_either():
    """The haircut, then a plumber at home from 11:10 to 11:40, past the bank's start at 11:29: the drive back
    stops at the plumber, no drive there is written (it would start after the bank does), and he is told."""
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 29), at(14, 12), NEAR_B)
    home = mine("h", "Plumber", at(14, 11, 10), at(14, 11, 40), HOME)
    p = _run_near([first, second, home])
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 10))
    assert k(DRIVE_THERE, second, "there") not in p.wants
    assert not [x for x in _drives(p) if x[0] < max(home.end, second.end) and x[1] > home.start], _drives(p)
    assert list(p.issues) == [f"{IMPOSSIBLE}|{second.key}"]
    assert p.issues[f"{IMPOSSIBLE}|{second.key}"].detail.endswith("is no time between.")


def test_legs_write_no_run_from_after_its_moment_and_keep_a_pickups_gap():
    """_legs on its own, for what _chain can leave: a run whose way there would start at or after its moment gets
    no block (nothing goes over what he has at home), and a pickup that holds a whole gap keeps it though its way
    on has failed."""
    from harness import sync_plan as sp
    school = fam("s", "School", at(16, 8), at(16, 8, 25))
    utc = lambda x: x.astimezone(UTC)                                      # noqa: E731
    for kind, moment in ((sp.DROP, at(16, 8)), (sp.PICK, at(16, 8, 25))):
        for since in (moment, moment + timedelta(minutes=5)):
            stop = sp._Stop(kind, utc(moment), utc(moment), SCHOOL, school, "the run", there=15, back=15,
                            since=utc(since))
            out = sp.Plan()
            sp._legs(out, stop, Z)
            assert out.wants == {}, (kind, since)
    pick = sp._Stop(sp.PICK, utc(at(16, 8, 25)), utc(at(16, 8, 25)), SCHOOL, school, "the school pickup", there=0,
                    back=sp._FAIL, since=utc(at(16, 8)))
    out = sp.Plan()
    sp._legs(out, pick, Z)
    assert [(w.start, w.end) for w in out.wants.values()] == [(utc(at(16, 8)), utc(at(16, 8, 25)))]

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

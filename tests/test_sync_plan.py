"""The one sync's planner (sync_plan.py, ONESYNC.md Planning rules 1 to 9): pure, with fake lookups."""
from __future__ import annotations

import random
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

import message_rules
from harness import family_copy
from harness.sync_model import (ATTEND, COPY, DRIVE_BACK, DRIVE_THERE, FAMILY, IMPOSSIBLE, KIDS, MAYBE, PERSONAL,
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


def run(personal=(), family=(), classes=None, exceptions=(), now=NOW, cfg=CFG, kept=(), linked=None):
    world = World(list(personal), list(family), dict(classes or {}), frozenset(exceptions), cfg, now,
                  frozenset(kept), linked=dict(linked or {}))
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
    gym = mine("g", "Gym", at(14, 11, 45), at(14, 12, 30), GYM)
    p = run([PT, gym])
    assert span(p, k(DRIVE_BACK, PT, "back")) == (at(14, 11), at(14, 11, 30))
    # 0.28.1: the drive there starts no earlier than the drive back ends (rounded, they'd overlap).
    assert span(p, k(DRIVE_THERE, gym, "there")) == (at(14, 11, 30), at(14, 11, 45))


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
    assert span(p, k(SCHOOL_DROP, school, "drop")) == (at(16, 7, 45), at(16, 8))
    assert span(p, k(SCHOOL_PICK, school, "pick")) == (at(16, 14, 45), at(16, 15, 15))
    assert p.wants[k(SCHOOL_DROP, school, "drop")].title == "Busy (school drop-off)"
    assert p.wants[k(SCHOOL_PICK, school, "pick")].title == "Busy (school pickup)"
    assert len(p.wants) == 2 and not p.issues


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
    assert [i.kind for i in p.issues.values()] == [IMPOSSIBLE]
    assert p.issues[f"{IMPOSSIBLE}|{b.key}"].detail == (
        "No time to get to the school drop-off on Wed Dec 16 at 8:05 AM: the drive from the school drop-off "
        "takes 12 minutes, and there are 5 minutes between.")
    # Nothing near it knows it was there: the first drop-off and the appointment's drives are as without it.
    for key in (k(SCHOOL_DROP, a, "drop"), k(DRIVE_THERE, gym, "there"), k(DRIVE_BACK, gym, "back")):
        assert p.wants.get(key) == alone.wants.get(key)
    # The pickups are an hour apart: both are his.
    assert {k(SCHOOL_PICK, a, "pick"), k(SCHOOL_PICK, b, "pick")} <= set(p.wants)


def test_the_issue_names_the_moment_of_the_run_it_is_about():
    a, b, classes = two_schools((9, 0), (15, 5))
    p = run(family=[a, b], classes=classes, now=DEC_14)
    assert k(SCHOOL_PICK, b, "pick") not in p.wants and k(SCHOOL_DROP, b, "drop") in p.wants
    assert "the school pickup on Wed Dec 16 at 3:05 PM" in p.issues[f"{IMPOSSIBLE}|{b.key}"].detail


def test_taking_the_first_run_off_by_hand_gives_him_the_second():
    a, b, classes = two_schools()
    p = run(family=[a, b], classes=classes, now=DEC_14, exceptions={(SCHOOL_DROP, "2026-12-16", a.key)})
    assert k(SCHOOL_DROP, a, "drop") not in p.wants and not p.issues
    assert span(p, k(SCHOOL_DROP, b, "drop")) == (at(16, 7, 35), at(16, 8, 5))          # from home: 20, so 30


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

HM, CM = "hm-" + "a1" * 16, "cm" + "b2" * 16         # calendar_change's fixed ids: Family and Gmail
LINK = {HM: CM}                                      # one request made both (sync_links.py)


@pytest.mark.parametrize("his,why", [
    (mine("u1", "Recital", at(16, 18), at(16, 19), GYM, ext_id=CM), "as asked"),
    (mine("u1", "Silas's recital", at(16, 18), at(16, 19), GYM, ext_id=CM), "renamed on Gmail"),
    (mine("u1", "Recital", at(17, 17), at(17, 19, 30), GYM, ext_id=CM), "moved on Gmail"),
])
def test_an_event_he_asked_for_on_both_calendars_is_planned_from_gmail_only(his, why):
    recital = fam(HM, "Recital", at(16, 18), at(16, 19), GYM)
    p = run([his], [recital], {recital.key: "attend"}, linked=LINK)
    assert {w.source for w in p.wants.values()} == {his.key} and not p.issues, why
    assert {w.role for w in p.wants.values()} == {DRIVE_THERE, DRIVE_BACK}, why       # "Recital" has no copy word
    assert run([his], [recital], linked=LINK).wants == p.wants, why     # not judged yet: no "maybe busy" either


def test_an_edit_on_the_family_half_changes_nothing_either():
    his = mine("u1", "Recital", at(16, 18), at(16, 19), GYM, ext_id=CM)
    moved = fam(HM, "Recital (new hall)", at(16, 13), at(16, 14), CLINIC)
    assert run([his], [moved], {moved.key: "attend"}, linked=LINK).wants == run([his]).wants


def test_two_separate_adds_with_the_same_details_both_plan():
    """Nothing links them, so the Family one is never left out, however alike the two are."""
    recital = fam(HM, "Recital", at(16, 18), at(16, 19), GYM)
    his = mine("u1", "Recital", at(16, 18), at(16, 19), GYM, ext_id=CM)
    for linked in ({}, {"hm-" + "0f" * 16: CM}, {HM: "cm" + "0e" * 16}):
        p = run([his], [recital], {recital.key: "attend"}, linked=linked)
        assert k(ATTEND, recital) in p.wants
    school = fam(HM, "School", at(16, 8), at(16, 15))
    same = mine("u1", "School", at(16, 8), at(16, 15), SCHOOL, ext_id=CM)
    p = run([same], [school], {school.key: "school"}, now=DEC_14)
    assert {w.role for w in p.wants.values() if w.source == school.key} == {SCHOOL_DROP, SCHOOL_PICK}


@pytest.mark.parametrize("gone", [[], [mine("u1", "Recital", at(16, 18), at(16, 19), GYM, ext_id=CM, cancelled=True)]])
def test_with_its_gmail_half_gone_the_family_half_stands_alone(gone):
    recital = fam(HM, "Recital", at(16, 18), at(16, 19), GYM)
    assert k(ATTEND, recital) in run(gone, [recital], {recital.key: "attend"}, linked=LINK).wants


def _series(make, uid, days, hour=18, **kw):
    """Days of a series: {the day each was first set for: the day it is on now}, as the readers give them."""
    out = []
    for first, now in days.items():
        inst = at(first, hour).astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
        ext = {"ext_id": CM if first == now else f"{CM}_{inst}"} if make is mine else {}
        out.append(Src(PERSONAL if make is mine else FAMILY, uid, inst, at(now, hour), at(now, hour + 1), False,
                       "Choir", GYM, calendar_name=ME if make is mine else "Family", **ext, **kw))
    return out


@pytest.mark.parametrize("gmail,left,why", [
    ({15: 15, 22: 22, 29: 29}, set(), "every day on both"),
    ({15: 15, 22: 23, 29: 29}, set(), "one day moved on Gmail"),
    ({15: 15, 29: 29}, {22}, "one day taken off Gmail: that day stands alone"),
    ({16: 16, 23: 23, 30: 30}, set(), "the Gmail series put on another weekday"),
    ({16: 16, 30: 30}, {22}, "another weekday, and one day taken off"),
    ({}, {15, 22, 29}, "the Gmail series gone"),
])
def test_a_series_he_asked_for_on_both_is_matched_day_by_day(gmail, left, why):
    family = _series(fam, HM, {d: d for d in (15, 22, 29)})
    his = _series(mine, "u1", gmail)
    p = run(his, family, {s.key: "attend" for s in family}, linked=LINK)
    assert {w.start.astimezone(Z).day for w in p.wants.values() if w.role == ATTEND} == left, why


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


def _run_near(personal, now=NOW):
    drives = {frozenset({HOME, NEAR_A}): 7, frozenset({HOME, NEAR_B}): 7, frozenset({NEAR_A, NEAR_B}): 3}
    places = {**PLACES, NEAR_A: NEAR_A, NEAR_B: NEAR_B}
    world = World(list(personal), [], {}, frozenset(), CFG, now, frozenset())
    return plan(world, drive=lambda a, b: drives.get(frozenset({a, b})), place=places.get)


def _drives(p):
    return sorted((w.start, w.end) for w in p.wants.values() if w.role in (DRIVE_THERE, DRIVE_BACK))


def _no_overlap(spans):
    return all(a[1] <= b[0] for a, b in zip(spans, spans[1:]))


def test_a_gap_shorter_than_both_rounded_drives_never_overlaps_them():
    # Home and back fits the 14 minutes as found (7 + 7), but each drive rounds up to 15.
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 14), at(14, 12), NEAR_B)
    p = _run_near([first, second])
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))
    assert k(DRIVE_THERE, second, "there") not in p.wants      # no room left after the drive back
    assert _no_overlap(_drives(p)), _drives(p)


def test_a_drive_there_starts_when_the_drive_back_ends():
    first = mine("a", "Haircut", at(14, 10), at(14, 11), NEAR_A)
    second = mine("b", "Bank", at(14, 11, 20), at(14, 12), NEAR_B)
    p = _run_near([first, second])
    assert span(p, k(DRIVE_BACK, first, "back")) == (at(14, 11), at(14, 11, 15))
    assert span(p, k(DRIVE_THERE, second, "there")) == (at(14, 11, 15), at(14, 11, 20))
    assert _no_overlap(_drives(p)), _drives(p)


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

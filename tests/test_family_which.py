"""Which of his events go on Family (the owner, Nov 24 and Dec 2): a timed one he shows as busy, and an all-day one
marked as a day off. Never told by a word in its title, its length or its place."""
from dataclasses import replace
from datetime import date, timedelta

import pytest

from harness import caldav, effects, google_cal, prompts, sync_engine, sync_plan
from harness.ledger import iso
from harness.sync_model import COPY, FAMILY, SCHOOL_DROP, SCHOOL_PICK, TRIP, Want
from harness.sync_write import Op
from fake_caldav import FAMILY_PATH, no_network, props  # noqa: F401
from test_sync_engine import (TOMORROW, TZ, activate, at, classify, copies, fam_ics, proof_passed, settle,  # noqa: F401
                              store, tick, timed)
from test_sync_engine import all_day, found as found_raw
from test_calendar_requests_just_happen import gmail_titled, m, plain_prompt  # noqa: F401
from test_discord_keeper import OWNER
from test_family_names import run, w, world  # noqa: F401
from test_sync_plan import CLINIC, FLIGHT, HOME, STAY, at as on, fam, found, k, mine

MON = date(2026, 12, 14)


def shared(src, *family, now=None, kept=()):
    p = run([src], family, kept=kept, **({"now": now} if now else {}))
    got = p.wants.get(k(COPY, src))
    return got and got.title


def his(title, place="", minutes=30, hour=10, day=14, make=mine, **kw):
    s = on(day, hour)
    return replace(make("a", title, s, s + timedelta(minutes=minutes), place), **kw)


@pytest.mark.parametrize("src, want", [
    # His and shown as busy: whatever it is called, however short, with a place, without one or at home.
    (his("Lunch with Kit", "5 Spruce St, Town, VA"), "Alex - Lunch with Kit"),
    (his("Doctor on call", CLINIC), "Alex - Doctor on call"), (his("Haircut"), "Alex - Haircut"),
    (his("Team sync", "Zoom", 600), "Alex - Team sync"), (his("Plumber", HOME, 60), "Alex - Plumber"),
    (his("PT", "", 60, inst="x"), "Alex - PT"),                                            # a day of a series
    (his("Therapy", CLINIC, private=True, marked=True), "Alex busy"),
    # Shown as free: a reminder to himself.
    (his("Livestream", CLINIC, transparent=True), None), (his("Call the bank", transparent=True), None),
    # Someone else's: only once accepted, and never in their words.
    (his("Lunch", CLINIC, organizer="kit@example.com", partstat="ACCEPTED"), "Alex busy"),
    (his("Flight to Denver (ZZ 101)", organizer="kit@example.com", partstat="ACCEPTED"), "Alex busy"),
    *((his("Lunch", CLINIC, organizer="kit@example.com", partstat=p), None)
      for p in ("TENTATIVE", "NEEDS-ACTION", "DECLINED", "")),
    (his("Lunch", CLINIC, organizer="kit@example.com", partstat="ACCEPTED", transparent=True), None),
    # Found in his mail: the sender's title isn't said, a flight's city and number are.
    (his("Table for two at Alba", "Alba", make=found), "Alex busy"),
    (his("Reed Dental checkup", CLINIC, make=found), "Alex - Dentist"),
    (his("Flight to Denver (ZZ 101)", "Airport", make=found), "Alex - Flight to Denver (ZZ 101)"),
])
def test_which_timed_events_go_on_family(src, want):
    assert shared(src) == want
    got = run([src]).wants.get(k(COPY, src))
    assert not (want == "Alex busy" and got.location)


def test_an_all_day_event_goes_on_only_when_something_says_he_is_off():
    def day(title, **kw):
        return replace(mine("off", title, MON, MON + timedelta(days=1)), **kw)
    for kind in ("outOfOffice", google_cal.DAY_OFF):
        off = day("Day off", kind=kind)
        p = run([off])
        got = p.wants[k(COPY, off)]
        assert (got.title, got.all_day, got.start, got.end) == ("Alex - Day off", True, MON, MON + timedelta(days=1))
        assert not [x for x in p.wants.values() if x.cal != FAMILY] and not p.issues
    assert shared(day("Day off")) is None and shared(day("Order the feed")) is None     # busy alone says nothing
    assert shared(day("Day off", kind=google_cal.DAY_OFF, transparent=True)) is None
    assert shared(day("Leave", kind=google_cal.DAY_OFF, private=True, marked=True)) == "Alex busy"
    assert shared(day("Retreat", kind="outOfOffice", organizer="kit@example.com", partstat="ACCEPTED")) is None


def test_the_specialist_can_say_a_day_off():
    [change] = [x for x in prompts.output_schema(lambda s: False, calendar_change=True)["properties"]["output"]["anyOf"]
                if x["properties"].get("effect_type", {}).get("enum") == ["calendar_change"]]
    kinds = change["properties"]["params"]["properties"]["changes"]["items"]["properties"]["kind"]["enum"]
    assert "off" in kinds and "a day off work, a holiday or travel of his, kind is off" in prompts.PROPOSAL_CHANGE


OFF = {"calendar": "gmail", "op": "add", "title": "Day off", "dates": "", "start": "2026-11-20", "end": "2026-11-20",
       "days": "", "until": "", "location": "", "every": "", "kind": "off"}


def test_a_day_off_is_said_only_on_an_all_day_add_to_gmail():
    def shape(**kw):
        return effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [{**OFF, **kw}]})
    assert shape()["changes"][0]["kind"] == "off"
    times = {"start": "2026-11-20T10:00:00-06:00", "end": "2026-11-20T11:00:00-06:00"}
    for bad in ({"calendar": "family"}, times, {"op": "move", "dates": "2026-11-19"}, {"kind": "kids"}):
        with pytest.raises(effects.ParamError):
            shape(**bad)


@pytest.mark.cain_builds
def test_a_day_off_he_asks_for_carries_the_mark_the_sync_reads(m):
    from harness import sync_read
    for title, kind in (("Day off", "off"), ("Order the feed", "")):
        got = m.handover(paired=OWNER, message=m.he_says(f"put {title} on Nov 20"),
                         change={"changes": [{**OFF, "title": title, "kind": kind}]})
        assert got["status"] == "executed", got
        [e] = gmail_titled(m, title)
        assert sync_read._said_kind(e, e) == (google_cal.DAY_OFF if kind else "")
    sent = []
    m.cc.google.insert = lambda address, event: sent.append(event) or caldav.Outcome("ok")
    step = m.cc._gmail_add({**OFF, "smoke": "run1", "smoke_nonce": "n1"}, "k")
    with pytest.raises(Exception):
        step.run()                                                  # nothing there to read back
    assert set(sent[0]["extendedProperties"]["private"].values()) == {google_cal.DAY_OFF, "run1", "n1"}


def test_a_trip_stays_one_block_and_nothing_joins_it():
    lunch, off = his("Lunch", "Cafe", day=15), replace(
        mine("off", "Leave", MON, MON + timedelta(days=2)), kind=google_cal.DAY_OFF)
    p = run([STAY, FLIGHT, lunch, off])
    assert [x.role for x in p.wants.values() if x.cal == FAMILY] == [TRIP]


@pytest.mark.parametrize("title, start, there", [
    ("PT with Sam", 10, True), ("pt, with Sam!", 10, True), ("Alex PT", 10, True),
    ("PT with Sam", 11, False),                       # another time
    ("PT", 10, False), ("Robin PT", 10, False),       # not the same words, and not his by name: someone else's
])
def test_what_the_family_already_has_is_not_put_there_twice(title, start, there):
    theirs = fam("theirs", title, on(14, start), on(14, start + 1))
    assert (shared(his("PT with Sam", CLINIC, 60), theirs) is None) == there


@pytest.mark.parametrize("title, minutes, there", [
    ("Dentist", 120, True), ("Dentist", 30, False), ("Alex dentist", 30, True), ("Robin - Dentist", 120, False),
    ("Robin and Alex dentist", 120, True)])
def test_someone_elses_at_the_same_hour_never_hides_his(title, minutes, there):
    theirs = fam("theirs", title, on(14, 10), on(14, 10) + timedelta(minutes=minutes))
    assert (shared(his("Dentist", CLINIC, 120), theirs) is None) == there
    all_day = fam("theirs", title, MON, MON + timedelta(days=1))
    assert shared(his("Dentist", CLINIC, 120), all_day) == "Alex - Dentist"
    off = replace(mine("off", "Dentist", MON, MON + timedelta(days=1)), kind=google_cal.DAY_OFF)
    assert (shared(off, all_day) is None) == (title in ("Dentist", "Alex dentist", "Robin and Alex dentist"))
    longer = replace(all_day, end=MON + timedelta(days=2))
    assert (shared(off, longer) is None) == ("Alex" in title)


def test_what_google_made_from_his_mail_is_shown_free_by_google_not_by_him():
    school = fam("s", "School", on(14, 8), on(14, 15))
    runs = {k(SCHOOL_DROP, school, "drop"), k(SCHOOL_PICK, school, "pick")}

    def blocks(*his_own):
        return {key for key, x in run(his_own, [school], {school.key: "school"}, now=on(14, 0)).wants.items()
                if x.cal != FAMILY}
    assert blocks() == runs
    assert blocks(STAY, FLIGHT) == set()                                    # away: no run, no drive to an airport
    assert blocks(FLIGHT) == runs - {k(SCHOOL_DROP, school, "drop")}         # on no trip, he is still on the plane
    table = his("Table at Alba", CLINIC, 60, 11, make=found)
    assert blocks(table) == runs and shared(table) == "Alex busy"
    for free in (replace(FLIGHT, kind=""), replace(FLIGHT, kind="mail_dates")):                 # he, or the App, said free
        assert blocks(free) == runs and shared(free) is None
    assert blocks(replace(STAY, kind="")) == runs
    assert shared(found("c", "Conference", MON, MON + timedelta(days=2))) is None               # all day, on no trip


def test_of_two_alike_the_one_an_old_copy_belongs_to_is_kept():
    from harness import family_copy
    a, b = (mine(u, "Tire shop", on(14, 10), on(14, 11), CLINIC) for u in "ab")
    for src in (a, b):
        got = [key for key, x in run([a, b], kept=(family_copy._key(src.occurrence()),)).wants.items() if x.cal == FAMILY]
        assert got == [k(COPY, src)]


def test_a_trip_wins_over_a_copy_that_reads_the_same():
    [trip] = [x for x in run([STAY, FLIGHT]).wants.values() if x.role == TRIP]
    for uid in "az":
        same = replace(mine(uid, trip.title, trip.start, trip.end), kind=google_cal.DAY_OFF)
        got = [x.role for x in run([STAY, FLIGHT, same], kept=(k(COPY, same),)).wants.values() if x.cal == FAMILY]
        assert got == [TRIP]


def test_twice_on_his_own_calendar_is_once_on_family():
    a, b = (mine(u, "Tire shop", on(14, 10), on(14, 11), CLINIC) for u in "ab")
    for kept in ((), (k(COPY, a),), (k(COPY, b),)):
        got = [key for key, x in run([a, b], kept=kept).wants.items() if x.cal == FAMILY]
        assert len(got) == 1 and (not kept or got == [*kept])


def test_a_past_event_gets_no_copy_and_one_there_stays():
    lunch = his("Lunch", CLINIC)
    assert shared(lunch, now=on(14, 12)) is None and shared(lunch, now=on(14, 12), kept=(k(COPY, lunch),))


# -- appointments this App found in his mail (mail_dates.py) -------------------------------------------------

def note(title="Appt: Dentist, Dr Reed", hour=10, minute=0, place="", **kw):
    s = on(14, hour, minute)
    return replace(mine("note", title, s, s + timedelta(hours=1), place),
                   **{"mail": True, "marked": True, "private": True, "kind": "mail_dates", **kw})


def test_an_appointment_from_his_mail_goes_on_as_busy():
    got = run([note(place=CLINIC)]).wants[k(COPY, note())]
    assert (got.title, got.location, got.start) == ("Alex busy", "", on(14, 10))
    assert shared(note(transparent=True)) is None                                   # shown as free
    assert shared(note(marked=False)) == "Alex - Dentist"                           # he took the private mark off
    assert shared(note("Appt: Oil change", marked=False)) == "Alex - Appointment"   # never the sender's words


@pytest.mark.parametrize("title, hour, minute, there", [
    ("Dentist", 10, 0, True), ("dentist: Dr. Reed", 10, 0, True), ("Alex teeth", 10, 0, True),
    ("Alex dentist", 10, 10, True),
    ("Robin dentist", 10, 0, False), ("School play", 10, 0, False), ("Dentist", 10, 10, False),     # maybe someone else's
    ("Dentist", 10, 30, False), ("Alex teeth", 10, 10, False),                      # another time
])
def test_an_appointment_from_his_mail_the_family_typed_is_not_put_there_twice(title, hour, minute, there):
    s = on(14, hour, minute)
    for kept in ((), (k(COPY, note()),)):
        assert (shared(note(), fam("theirs", title, s, s + timedelta(hours=1)), kept=kept) is None) == there
    assert "Alex" in title or shared(note(), fam("theirs", title, s, s + timedelta(minutes=30))) == "Alex busy"


@pytest.mark.parametrize("title, minute, once", [
    ("Counseling session", 0, True), ("Dentist", 10, True), ("Haircut", 10, False), ("Dentist", 40, False)])
def test_an_appointment_from_his_mail_he_also_put_on_gmail_is_once(title, minute, once):
    s = on(14, 10, minute)
    own = mine("own", title, s, s + timedelta(minutes=50), CLINIC)
    for kept in ((), (k(COPY, note()),)):
        p = run([note(place=CLINIC), own], kept=kept)
        got = sorted(x.title for x in p.wants.values() if x.cal == FAMILY)
        assert got == [f"Alex - {title}"] + ([] if once else ["Alex busy"])
    p = run([note(place=CLINIC), own])
    assert not once or not p.issues and all("own" in x.source for x in p.wants.values())     # and drives once
    for other in (replace(own, transparent=True), replace(own, organizer="kit@example.com", partstat="TENTATIVE")):
        assert shared_among([note(), other]) == ["Alex busy"]                        # not on Family itself


def shared_among(events):
    return [x.title for x in run(events).wants.values() if x.cal == FAMILY]


def test_beside_the_one_google_made_ours_keeps_its_drives_and_is_not_said_twice():
    ours, theirs = note(place=CLINIC), his("Reed Dental checkup", CLINIC, 60, make=found)
    got = run([ours, theirs]).wants
    assert [x.title for x in got.values() if x.cal == FAMILY] == ["Alex - Dentist"]
    assert {x.role for x in got.values() if x.source == ours.key} == {"drive_there", "drive_back"}
    flight = his("Flight to Denver (ZZ 101)", make=found)                   # another thing at the same hour
    assert sorted(x.title for x in run([ours, flight]).wants.values() if x.cal == FAMILY) == [
        "Alex - Flight to Denver (ZZ 101)", "Alex busy"]


def test_a_long_calendar_is_gone_through_once(monkeypatch):
    seen, real = [], sync_plan._for_family
    monkeypatch.setattr(sync_plan, "_for_family", lambda src: seen.append(src) or real(src))
    run([his(f"Lunch {i}", day=1 + i % 28, hour=i % 20, uid=f"l{i}") for i in range(200)])
    assert len(seen) <= 400


def put_note(w, n, day, hour=15, what="Dentist, Dr Reed"):
    eid = google_cal.event_id(f"mail:{n}")
    w.g.put(google_cal._note_body(eid, f"Appt: {what}", day, at(day, hour), busy=True))
    return eid


# -- on the real engine ------------------------------------------------------------------------------------

def many(w, n, first=TOMORROW):
    for i in range(n):
        s = at(first + timedelta(days=i), 12)
        w.g.put(timed(f"l{i}", f"Lunch {i}", s, s + timedelta(hours=1), location="Cafe"))


def names(w):
    return sorted((v[1], v[0]) for v in copies(w.ic).values())


def test_the_first_run_puts_a_few_on_at_a_time_soonest_first_and_settles(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    many(w, 20)
    seen, before = [], 0
    for _ in range(12):
        tick(w, 120)
        seen.append(len(copies(w.ic)) - before)
        before = len(copies(w.ic))
    assert max(seen) == sync_engine.NEW_COPIES and sum(seen) == sync_engine.NEW_A_DAY == 12
    assert [t for _, t in names(w)] == [f"Alex - Lunch {i}" for i in range(12)]
    assert not [h for h in store(w).open_health() if h.kind in ("write", "switch")]      # waiting is no fault
    w.g.put(timed("soon", "Tire shop", at(TOMORROW, 16), at(TOMORROW, 17), location="Garage"))
    settle(w)
    assert "Alex - Tire shop" in [t for _, t in names(w)]           # what is near doesn't wait for tomorrow
    w.clock.advance(days=1)
    settle(w, 20)
    assert len(names(w)) == 21
    n = len([x for x in w.ic.methods() if x in ("PUT", "DELETE")])
    settle(w, 30)
    assert len([x for x in w.ic.methods() if x in ("PUT", "DELETE")]) == n


def test_an_appointment_from_his_mail_follows_on_family_and_a_block_never_goes_on(w, monkeypatch):
    classify(w, monkeypatch, {"Recital": "attend"})
    w.ic.seed(FAMILY_PATH + "recital.ics", fam_ics("recital", "Recital", at(TOMORROW, 18), at(TOMORROW, 19)))
    eid = put_note(w, 1, TOMORROW)
    activate(w)
    assert [e for e in w.g.events if e.startswith("hs")]                             # the sync's own block is there
    [(path, got)] = copies(w.ic).items()
    assert got[0] == "Alex busy" and got[1] == at(TOMORROW, 15) and "Reed" not in w.ic.events[path][1]
    n = len([x for x in w.ic.methods() if x in ("PUT", "DELETE")])
    settle(w, 30)
    assert len([x for x in w.ic.methods() if x in ("PUT", "DELETE")]) == n
    later = TOMORROW + timedelta(days=1)
    w.g.edit(eid, **google_cal.note_span(later, at(later, 9)))                       # as mail_dates moves one
    settle(w)
    assert {p: v[1] for p, v in copies(w.ic).items()} == {path: at(later, 9)}
    w.g.cancel(eid)
    settle(w)
    assert copies(w.ic) == {}


def test_the_first_run_with_many_from_his_mail_is_paced_too(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    for i in range(20):
        put_note(w, i, TOMORROW + timedelta(days=i))
    seen, before = [], 0
    for _ in range(12):
        tick(w, 120)
        seen.append(len(copies(w.ic)) - before)
        before = len(copies(w.ic))
    assert max(seen) == sync_engine.NEW_COPIES and sum(seen) == sync_engine.NEW_A_DAY


def test_a_trip_as_google_writes_it_goes_on_family(w, monkeypatch):
    classify(w, monkeypatch, {})
    day = TOMORROW + timedelta(days=5)
    w.g.put(found_raw(all_day("stay", "Stay at Harbor Inn", day, day + timedelta(days=2))))
    w.g.put(found_raw(timed("fly", "Flight to Denver (ZZ 101)", at(day, 9), at(day, 11), location="Town Airport")))
    w.g.put(timed("pt", "PT", at(day + timedelta(days=1), 9), at(day + timedelta(days=1), 10), location="Clinic"))
    activate(w)
    settle(w)
    [(title, start, _)] = copies(w.ic).values()
    assert title.startswith("Alex - Denver (out ") and title.endswith(" 9:00 AM ZZ 101)") and start == day
    assert w.g.ours() == {}


def test_a_test_event_of_the_check_after_installing_is_in_no_ones_way(w, monkeypatch):
    classify(w, monkeypatch, {})
    day, mark = TOMORROW + timedelta(days=5), {"extendedProperties": {"private": {"harness_smoke": "run1"}}}
    lunch = {"location": "2 Clinic Rd, Town, VA"}
    w.g.put({**timed("cm1", "Smoke test: Lunch", at(day, 12), at(day, 13), **lunch), **mark})
    w.g.put({**timed("cm2", "Smoke test: Weekly", at(day, 15), at(day, 16), **lunch), **mark,
             "recurrence": ["RRULE:FREQ=WEEKLY;COUNT=2"]})
    moved = {"dateTime": at(day, 15).isoformat(), "timeZone": TZ}
    w.g.put({**timed("cm2_1", "Smoke test: Weekly", at(day, 17), at(day, 18), **lunch), "recurringEventId": "cm2",
             "originalStartTime": moved})
    activate(w)
    settle(w)
    assert names(w) == [] and w.g.ours() == {}


def test_what_is_near_goes_first_whatever_failed_and_a_retry_that_landed_counts(w):
    now, day = w.clock(), w.clock().astimezone(at(TOMORROW, 0).tzinfo).date()

    def new(n, days):
        s = at(day + timedelta(days=days), 9)
        return Op("create", FAMILY, f"copy|{n}|", Want(FAMILY, f"copy|{n}|", COPY, n, s, s + timedelta(hours=1), False))

    def wrote(n, *states):
        with w.ledger.tx() as db:
            for state in states:
                db.execute("INSERT INTO sync_journal(key, cal, op, ext_id, gen, state, before, after, at, fence)"
                           " VALUES(?, ?, 'create', '', 0, ?, '', '', ?, 1)", (f"copy|{n}|", FAMILY, state, iso(now)))

    def go(*ops):
        return {o.want.title for o in w.e._few_new(list(ops), now)}
    week = [new(f"week{i}", 7) for i in range(6)]
    wrote("near", "failed")
    assert "near" in go(*week, new("near", 1)) and len(go(*week, new("near", 1))) == sync_engine.NEW_COPIES
    for i in range(11):
        wrote(f"done{i}", *(("failed", "readback") if i < 6 else ("readback",)))
    assert len(go(*week)) == 1 and go(*week, new("near", 1)) == {"near"}             # eleven went on; one is left
    wrote("done10", "readback")                                     # taken off and put on again: that is one more
    assert go(*week) == set() and go(*week, new("near", 1)) == {"near"}


def test_a_day_off_reaches_family_and_goes_with_it_and_so_does_the_switch_off(w, monkeypatch):
    classify(w, monkeypatch, {})
    day = TOMORROW + timedelta(days=3)
    w.g.put({"id": "off", "summary": "Day off", "start": {"date": day.isoformat()},
             "end": {"date": (day + timedelta(days=1)).isoformat()},
             "extendedProperties": {"private": {google_cal.KIND: google_cal.DAY_OFF}}})
    many(w, 2)
    activate(w)
    settle(w)
    [ics] = [ics for _, ics in w.ic.family().values() if "Day off" in ics]
    assert props(ics)["DTSTART"][0].endswith(f"VALUE=DATE:{day:%Y%m%d}") and "Alex - Day off" in ics
    w.g.cancel("off")
    settle(w)
    assert [t for _, t in names(w)] == ["Alex - Lunch 0", "Alex - Lunch 1"]
    w.opt["name"] = ""                                              # the first name taken out of the settings
    settle(w, 20)
    assert names(w) == []


def test_a_copy_of_his_that_he_typed_is_followed_not_taken_for_the_familys(w, monkeypatch):
    classify(w, monkeypatch, {})
    proof_passed(w)
    path = FAMILY_PATH + "typed.ics"
    w.ic.seed(path, fam_ics("typed", "Alex - Doctor", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.g.put(timed("reed", "Doctor", at(TOMORROW, 15), at(TOMORROW, 16), location="Clinic"))
    tick(w)
    from test_sync_engine import copy_key
    key = copy_key(w, "Doctor")
    with w.ledger.tx() as db:
        db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state, missing,"
                   " created_at, updated_at) VALUES(?,'typed',?,1,'','Doctor','Alex - Doctor',?,?,'live',0,'','')",
                   (key, path, at(TOMORROW, 15).isoformat(), at(TOMORROW, 16).isoformat()))
    activate(w)
    settle(w)
    assert len(w.ic.family()) == 1 and path in w.ic.events and "DELETE" not in w.ic.methods()

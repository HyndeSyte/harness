"""Which of his events go on Family (the owner, Nov 24 and Dec 2): a timed one he shows as busy, and an all-day one
marked as a day off. Never told by a word in its title, its length or its place."""
from dataclasses import replace
from datetime import date, timedelta

import pytest

from harness import sync_engine
from harness import effects, google_cal
from harness.sync_model import COPY, FAMILY, TRIP
from fake_caldav import FAMILY_PATH, no_network, props  # noqa: F401
from test_sync_engine import (TOMORROW, TZ, activate, at, classify, copies, fam_ics, proof_passed, settle,  # noqa: F401
                              store, tick, timed)
from test_calendar_requests_just_happen import gmail_titled, m, plain_prompt  # noqa: F401
from test_discord_keeper import OWNER
from test_family_names import run, w, world  # noqa: F401
from test_sync_plan import CLINIC, FLIGHT, HOME, STAY, at as on, fam, k, mine

MON = date(2026, 12, 14)


def shared(src, *family, now=None, kept=()):
    p = run([src], family, kept=kept, **({"now": now} if now else {}))
    got = p.wants.get(k(COPY, src))
    return got and got.title


def his(title, place="", minutes=30, hour=10, day=14, **kw):
    s = on(day, hour)
    return replace(mine("a", title, s, s + timedelta(minutes=minutes), place), **kw)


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
    (his("Table for two at Alba", "Alba", mail=True, private=True), "Alex busy"),
    (his("Flight to Denver (ZZ 101)", "Airport", mail=True, private=True), "Alex - Flight to Denver (ZZ 101)"),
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
        assert sync_read._said_kind(e) == (google_cal.DAY_OFF if kind else "")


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
    assert (shared(his("PT with Sam", CLINIC), theirs) is None) == there


def test_twice_on_his_own_calendar_is_once_on_family():
    a, b = (mine(u, "Tire shop", on(14, 10), on(14, 11), CLINIC) for u in "ab")
    for kept in ((), (k(COPY, a),), (k(COPY, b),)):
        got = [key for key, x in run([a, b], kept=kept).wants.items() if x.cal == FAMILY]
        assert len(got) == 1 and (not kept or got == [*kept])


def test_a_past_event_gets_no_copy_and_one_there_stays():
    lunch = his("Lunch", CLINIC)
    assert shared(lunch, now=on(14, 12)) is None and shared(lunch, now=on(14, 12), kept=(k(COPY, lunch),))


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

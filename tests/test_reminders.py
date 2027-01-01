"""The minutes at which his own calendar alerts him (reminders.py), and each event of his days ahead carrying them
(site_days.py). The script that writes the entry lives in the record; its form is in these examples. All made up."""
import json
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from harness import google_cal, ical, mail_dates, reminders, site_days, sync_engine, sync_read
from harness.reminders import ENTRY, UNKNOWN
from harness.sync_model import ATTEND, COPY, DRIVE_BACK, DRIVE_THERE, FAMILY, KIDS, PERSONAL, SCHOOL_DROP, SCHOOL_PICK
from fake_caldav import FAMILY_PATH
from test_site_days import NOW, build, events, site, src, u, want  # noqa: F401
from test_sync_engine import TOMORROW, activate, at, fam_ics, settle, store, tick, timed, w  # noqa: F401
from test_work_busy import WORK, Google, reader

UTC = timezone.utc


def z(t):
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def entry(made=NOW, own=(), usual="30", **more):
    """The script's entry: `own` are its parts, each items with a space between."""
    said = {"v": "1", "made": z(made), "until": z(made + timedelta(days=14)), "usual": usual, "parts": str(len(own)),
            **{f"own{i}": part for i, part in enumerate(own)}, **more}
    return {"id": ENTRY, "summary": "A note", "start": {"date": "2001-01-01"}, "end": {"date": "2001-01-02"},
            "extendedProperties": {"private": said}}


def answer(now=NOW, **kw):
    return reminders.read(json.dumps(entry(**kw)), now)


def ev(eid="visit", updated=NOW - timedelta(days=2), **more):
    return json.dumps({"id": eid, "updated": z(updated), **more})


START = u(6, 19)


# -- the script's answer ------------------------------------------------------------------------------------

def test_the_usual_minutes_and_each_event_that_differs():
    a = answer(own=("atstart=0 silent=none", "weekly@20270106T190000Z=10 odd=?"))
    assert reminders.of(a, ev(), "", START) == 30
    assert reminders.of(a, ev("atstart"), "", START) == 0
    assert reminders.of(a, ev("silent"), "", START) is None
    assert reminders.of(a, ev("odd"), "", START) == UNKNOWN
    # A day of a series goes by the series and the time it was first set for, moved or not.
    assert reminders.of(a, ev("weekly"), "20270106T190000Z", START) == 10
    assert reminders.of(a, ev("weekly"), "20270113T190000Z", START) == 30
    assert reminders.of(a, ev("weekly_x", recurringEventId="weekly"), "20270106T190000Z", START + timedelta(hours=3)) == 10
    assert reminders.of(answer(usual="none"), ev(), "", START) is None


def test_no_event_gets_a_guess():
    a = answer()
    assert reminders.of(a, ev(updated=NOW + timedelta(seconds=1)), "", START) == UNKNOWN      # changed after it looked
    assert reminders.of(a, ev(updated=NOW.replace(microsecond=0)), "", START) == 30
    assert reminders.of(a, ev(), "", NOW + timedelta(days=14)) == UNKNOWN                     # past the days it looked at
    assert reminders.of(a, None, "", START) == UNKNOWN
    assert reminders.of(a, json.dumps({"id": "visit"}), "", START) == UNKNOWN
    assert reminders.of(a, json.dumps({"id": "visit", "updated": "0001-01-01T00:00:00+14:00"}), "", START) == UNKNOWN
    # Under way when it looked: its reminder is past. One that starts in that second still has it.
    assert reminders.of(a, ev(), "", a.made - timedelta(seconds=1)) == UNKNOWN
    assert reminders.of(a, ev(), "", a.made) == 30


def test_only_an_alert_changed_keeps_the_old_minutes_until_the_script_looks_again():
    """Google moves `updated` for the event, never for its reminders, so nothing in the event says they changed."""
    before = ev(reminders={"useDefault": True})
    after = ev(reminders={"useDefault": False, "overrides": [{"method": "popup", "minutes": 60}]})
    old = answer(now=NOW + timedelta(minutes=15))
    assert reminders.of(old, before, "", START) == reminders.of(old, after, "", START) == 30
    assert reminders.of(answer(own=("visit=60",)), after, "", START) == 60
    assert reminders.TRUST == timedelta(hours=2)                        # the longest it can last, with the script down


@pytest.mark.parametrize("bad", [
    {"v": None}, {"v": "0"}, {"v": "2"}, {"usual": None}, {"usual": "?"}, {"usual": "x"}, {"usual": "-5"}, {"usual": "99999"},
    {"made": None}, {"made": "soon"}, {"made": "2027-01-05T14:00:00"}, {"until": None}, {"until": "2027-01-19T14:00:00"}, {"parts": None}, {"parts": "2"},
    {"parts": "-1"}, {"parts": "+1"}, {"parts": " 1"}, {"parts": "0001"}, {"parts": ""},
    {"made": "0001-01-01T00:00:00+14:00"}, {"until": "9999-12-31T23:59:59-14:00"},
    {"own": ("a=1  b=2",)}, {"own": ("a=1 a=2",)}, {"own": ("a",)}, {"own": ("a=40321",)}, {"own": ("",)},
])
def test_an_answer_of_another_version_or_not_whole_is_no_answer(bad):
    e = entry(own=bad.pop("own", ("a=1",)))
    said = {**e["extendedProperties"]["private"], **bad}
    e["extendedProperties"]["private"] = {k: v for k, v in said.items() if v is not None}
    assert reminders.read(json.dumps(e), NOW) is None


def test_no_entry_an_empty_one_or_an_old_one_is_no_answer():
    assert reminders.read(None, NOW) is None and reminders.read("not json", NOW) is None and reminders.read("[]", NOW) is None
    gone = {**entry(), "status": "cancelled"}
    empty = {k: v for k, v in entry().items() if k != "extendedProperties"}
    for e in (gone, empty):
        assert reminders.read(json.dumps(e), NOW) is None and not reminders.asked_for(json.dumps(e))
    assert not reminders.asked_for(None) and reminders.asked_for("not json") and reminders.asked_for(json.dumps(entry(v="0")))
    assert answer(now=NOW + timedelta(hours=1, minutes=59)) and answer(now=NOW - timedelta(minutes=4))
    assert answer(now=NOW + timedelta(hours=2, minutes=1)) is None and answer(now=NOW - timedelta(minutes=6)) is None


# -- in the message -----------------------------------------------------------------------------------------

def test_only_an_event_whose_minutes_are_known_says_them():
    some = [src("a", "Dentist", u(6, 15), u(6, 16)), src("b", "Quiet", u(6, 17), u(6, 18)), src("c", "New", u(6, 19), u(6, 20))]
    body, _ = build(some, alerts=({some[0].key: 30, some[1].key: None}, NOW, 45))
    got = events(body)
    assert got["Dentist"]["a"] == 30 and got["Quiet"]["a"] is None and "a" not in got["New"]
    assert body["read"]["alerts"] == "2027-01-05T14:00:09Z"
    # His usual ones go beside the days, for the new one; none is said as that, and nothing when they weren't read.
    assert body["usual"] == 45 and build(some, alerts=({}, NOW, None))[0]["usual"] is None
    bare = build(some)[0]
    assert "usual" not in bare
    assert bare["read"]["alerts"] is None and not any("a" in e for e in bare["events"])


def test_an_all_day_event_and_a_drive_never_say_any():
    trip = src("t", "Trip", date(2027, 1, 7), date(2027, 1, 8))
    visit = src("v", "Dentist", u(6, 15), u(6, 16))
    drives = [want(DRIVE_THERE, visit, u(6, 14, 30), u(6, 15)), want(DRIVE_BACK, visit, u(6, 16), u(6, 16, 30))]
    run = want(SCHOOL_DROP, visit, u(6, 12), u(6, 13))
    got = build([trip, visit], [*drives, run], alerts=({trip.key: 30, visit.key: 30, run[0]: 5, **{k: 30 for k, _ in drives}}, NOW, 30))[0]["events"]
    assert "Trip" in {e["t"] for e in got}
    assert {e["t"]: e.get("a") for e in got if "a" in e} == {"Dentist": 30, "School drop-off": 5}


def test_a_school_run_goes_by_its_own_block_and_a_block_at_another_time_isnt_the_events():
    school = src("s1", "School", u(6, 13), u(6, 20), cal=FAMILY)
    drop, later = want(SCHOOL_DROP, school, u(6, 12, 45), u(6, 13, 15)), want(ATTEND, school, u(6, 15), u(6, 20))
    rows = {ENTRY: json.dumps(entry(own=("b1=5 b2=10",))), "b1": ev("b1"), "b2": ev("b2")}
    off = SimpleNamespace(source=lambda cal: {k: SimpleNamespace(raw=v) for k, v in rows.items()}, clear_health=lambda key: None,
                          ledger=SimpleNamespace(get_meta=lambda k: None, set_meta=lambda k, v: None))
    blocks = {drop[0]: SimpleNamespace(ext_id="b1"), later[0]: SimpleNamespace(ext_id="b2")}
    got = site_days.SiteDays(SimpleNamespace(store=off), None)._alerts(dict([drop, later]), {school.key: school}, blocks, NOW)
    assert got == ({drop[0]: 5, school.key: None}, NOW.replace(microsecond=0), 30)


# -- in the real sync ---------------------------------------------------------------------------------------

def ill(w, key=site_days.NO_MINUTES):
    h = store(w).health(key)
    return h is not None and not h.cleared_at


OUT = "left out"                         # never the script's own "?", which must not reach his site


def said(w):
    return {(e["t"], e["c"]): e.get("a", OUT) for e in w.sent[-1]["events"]}


def stamp(w, *ids, ago=timedelta(minutes=5)):
    for eid in ids:
        w.g.edit(eid, updated=z(w.clock() - ago))


def answers(w, *own, **more):
    w.g.put(entry(made=w.clock(), own=own, **more))
    tick(w, 20, 3)


def test_the_minutes_come_with_the_calendar_and_go_when_an_event_changes(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1))))
    w.g.put(timed("weekly1", "Class", at(TOMORROW, 18), at(TOMORROW, 19), updated=z(w.clock() - timedelta(days=1)),
                  recurrence=["RRULE:FREQ=DAILY;COUNT=2"]))
    activate(w)
    assert set(said(w).values()) == {OUT} and w.sent[-1]["read"]["alerts"] is None
    day = at(TOMORROW, 18).astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
    n = len(w.sent)
    answers(w, f"weekly1@{day}=none")
    assert len(w.sent) == n + 1                                         # known within a turn, not at the next quarter hour
    assert [e.get("a", OUT) for e in w.sent[-1]["events"]] == [30, None, 30]
    assert not any(ENTRY in json.dumps(b) or "A note" in json.dumps(b) for b in w.sent)
    w.g.edit("dentist1", summary="Dentist, moved", updated=z(w.clock() + timedelta(seconds=1)))
    tick(w, 20, 3)
    assert said(w)[("Dentist, moved", "me")] == OUT
    answers(w)
    assert said(w)[("Dentist, moved", "me")] == 30


def test_a_family_event_goes_by_its_own_block_on_his_gmail(site, monkeypatch):
    w = site
    monkeypatch.setattr(sync_engine.sync_classes, "classes", lambda ledger, family, raw, tz, name="": {
        s.key: "attend" if s.title == "Recital" else "none" for s in family})
    w.ic.seed(FAMILY_PATH + "rec1.ics", fam_ics("rec1", "Recital", at(TOMORROW, 18), at(TOMORROW, 19)))
    w.ic.seed(FAMILY_PATH + "pic1.ics", fam_ics("pic1", "Picnic", at(TOMORROW, 11), at(TOMORROW, 12)))
    activate(w)
    block = next(r.ext_id for r in store(w).owned_in(PERSONAL, live_only=True).values() if r.role == ATTEND)
    stamp(w, block)
    answers(w)
    # The one with nothing on his Gmail calendar alerts him nowhere today, and doesn't here.
    assert said(w) == {("Recital", "family"): 30, ("Picnic", "family"): None}
    answers(w, f"{block}=none")
    assert said(w)[("Recital", "family")] is None
    # One whose block isn't there yet isn't "no reminder": it is not known.
    w.g.fail["POST"] = 500
    w.ic.seed(FAMILY_PATH + "rec2.ics", fam_ics("rec2", "Recital", at(TOMORROW, 20), at(TOMORROW, 21)))
    settle(w)
    answers(w, f"{block}=none")
    assert [e.get("a", OUT) for e in w.sent[-1]["events"]] == [None, None, OUT]


def test_the_hours_he_has_the_kids_have_what_their_block_has_and_the_family_event_no_second_one(site, monkeypatch):
    w = site
    monkeypatch.setattr(sync_engine.sync_classes, "classes", lambda ledger, family, raw, tz, name="": {s.key: "kids" for s in family})
    w.ic.seed(FAMILY_PATH + "class1.ics", fam_ics("class1", "Her class", at(TOMORROW, 13), at(TOMORROW, 14)))
    activate(w)
    block = next(r.ext_id for r in store(w).owned_in(PERSONAL, live_only=True).values() if r.role == KIDS)
    assert w.g.events[block]["reminders"] == {"useDefault": False}          # as the App makes it: it alerts him nowhere
    stamp(w, block)
    for his, minutes in (("none", None), ("10", 10), ("?", OUT)):
        answers(w, f"{block}={his}")
        assert said(w) == {("You have the kids", "me"): minutes, ("Her class", "family"): None}


def test_an_answer_that_stops_coming_ends_every_minute_and_is_said_once(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1))))
    activate(w)
    settle(w, 20)
    assert store(w).health(site_days.NO_MINUTES) is None                # never set up: nothing is missing
    answers(w)
    assert said(w) == {("Dentist", "me"): 30}
    w.clock.advance(hours=3)
    settle(w, 20)
    assert said(w) == {("Dentist", "me"): OUT} and w.sent[-1]["read"]["alerts"] is None
    item = store(w).health(site_days.NO_MINUTES)
    assert item and not item.cleared_at and "reminder" in item.detail
    answers(w)
    settle(w, 1)
    item = store(w).health(site_days.NO_MINUTES)
    assert said(w) == {("Dentist", "me"): 30} and (item is None or item.cleared_at)


def test_an_hour_google_paused_the_script_is_no_fault(site):
    """It answers each half hour and looks each quarter, so an hour's pause leaves an answer up to 1 hour 45 minutes old."""
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1))))
    activate(w)
    answers(w)
    w.clock.advance(hours=1, minutes=45)
    tick(w, 20, 3)
    assert said(w) == {("Dentist", "me"): 30} and not ill(w)
    w.clock.advance(minutes=15)                                         # and past 2 hours both end together
    tick(w, 20, 3)
    assert said(w) == {("Dentist", "me"): OUT} and w.sent[-1]["read"]["alerts"] is None and ill(w)


@pytest.mark.parametrize("bad", [{"v": "2"}, {"parts": "x"}])
def test_an_answer_that_cant_be_read_is_said_at_once(site, bad):
    w = site
    activate(w)
    answers(w)
    assert not ill(w)
    answers(w, **bad)
    assert ill(w)
    answers(w)
    assert not ill(w)
    answers(w, **bad)
    w.g.edit(ENTRY, status="cancelled")                                 # deleted while damaged: its last good answer still counts
    w.clock.advance(hours=2)
    settle(w, 20)
    assert ill(w)


def test_an_entry_he_deleted_is_said_only_once_the_script_is_down_too(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1))))
    activate(w)
    answers(w)
    w.g.edit(ENTRY, status="cancelled")
    settle(w, 20)
    assert said(w) == {("Dentist", "me"): OUT} and not ill(w)    # the script puts it back within 15 minutes
    w.clock.advance(hours=3)
    settle(w, 20)
    assert ill(w) and w.sent[-1]["read"]["alerts"] is None
    w.g.edit(ENTRY, status="confirmed")
    answers(w)
    assert said(w) == {("Dentist", "me"): 30} and not ill(w)


def test_a_script_he_stopped_himself_is_no_fault_and_stays_none(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1))))
    activate(w)
    answers(w)
    assert said(w) == {("Dentist", "me"): 30}
    w.g.put({k: v for k, v in entry(made=w.clock()).items() if k != "extendedProperties"})     # what stopMinutes leaves
    settle(w, 20)
    assert said(w) == {("Dentist", "me"): OUT}
    w.g.edit(ENTRY, status="cancelled")                                 # and he takes the empty entry off too
    w.clock.advance(hours=13)
    settle(w, 20)
    item = store(w).health(site_days.NO_MINUTES)
    assert item is None or item.cleared_at


def test_an_invitation_he_said_no_to_alerts_him_no_more(site):
    """It stays listed until he has seen his No go out (invites.py)."""
    class Invites:
        shown = staticmethod(lambda: lambda s: {"a": "no", "st": "done", "w": "no"} if s.title == "Party" else None)
        stamp = staticmethod(lambda: "")
    w = site
    w.e.site.invites = Invites()
    for eid, title, his in (("party1", "Party", "declined"), ("lunch1", "Lunch", "accepted")):
        w.g.put(timed(eid, title, at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1)),
                      organizer={"email": "sam@example.com"},
                      attendees=[{"email": "sam@example.com"}, {"email": "me@example.com", "self": True, "responseStatus": his}]))
    activate(w)
    answers(w)
    assert said(w) == {("Party", "me"): None, ("Lunch", "me"): 30}


def test_one_event_that_fails_has_none_and_is_told_and_the_rest_keep_theirs(site, monkeypatch, caplog):
    w, of = site, reminders.of
    for eid, title in (("dentist1", "Dentist"), ("lunch1", "Lunch")):
        w.g.put(timed(eid, title, at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1))))
    activate(w)
    monkeypatch.setattr(reminders, "of", lambda a, raw, *more: 1 / 0 if "Lunch" in raw else of(a, raw, *more))
    answers(w)
    assert said(w) == {("Dentist", "me"): 30, ("Lunch", "me"): OUT} and w.sent[-1]["read"]["alerts"]
    assert ill(w, site_days.LOST_MINUTES) and not ill(w)
    answers(w)
    assert sum("couldn't be worked out" in r.getMessage() for r in caplog.records) == 1       # logged once, not each turn
    monkeypatch.setattr(reminders, "of", of)
    answers(w)
    assert said(w) == {("Dentist", "me"): 30, ("Lunch", "me"): 30} and not ill(w, site_days.LOST_MINUTES)
    monkeypatch.setattr(reminders, "of", lambda *a: 1 / 0)
    answers(w)
    assert ill(w, site_days.LOST_MINUTES)
    w.g.put({k: v for k, v in entry(made=w.clock()).items() if k != "extendedProperties"})     # and he stops the script
    settle(w, 20)
    assert not ill(w, site_days.LOST_MINUTES) and not ill(w)


@pytest.mark.parametrize("told", [True, False])
def test_minutes_that_cant_be_worked_out_never_hold_back_his_days(site, monkeypatch, told):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    monkeypatch.setattr(reminders, "read", lambda *a: 1 / 0)
    if not told:                                                        # nor when health can't be written either
        monkeypatch.setattr(w.e.site, "_say_mute", lambda *a: 1 / 0)
    w.g.edit("dentist1", summary="Dentist, moved")
    answers(w)
    assert said(w) == {("Dentist, moved", "me"): OUT} and w.sent[-1]["read"]["alerts"] is None
    assert ill(w, site_days.LOST_MINUTES) == told


def test_a_date_the_app_wrote_from_his_mail_goes_by_the_same_rule(site):
    """An appointment with a time has the minutes his calendar gives it; an all-day deadline has none."""
    w, day = site, TOMORROW
    due, appt, off = (mail_dates.note_id(k) for k in ("m1", "m2", "m3"))
    w.g.put(google_cal._note_body(due, "Due: Library books", day))
    w.g.put(google_cal._note_body(appt, "Appt: Eye exam", day, at(day, 9), busy=True))
    w.g.put(google_cal._note_body(off, "Appt: Car service", day, at(day, 12), busy=True))
    activate(w)
    stamp(w, due, appt, off)
    answers(w, f"{off}=none")
    assert said(w) == {("Due: Library books", "me"): OUT, ("Appt: Eye exam", "me"): 30, ("Appt: Car service", "me"): None}


# -- the script's own entry is no event: nowhere shown, copied or counted, even if he moves it to a day of his -----

MOVED = {"start": {"dateTime": at(TOMORROW, 10).isoformat()}, "end": {"dateTime": at(TOMORROW, 11).isoformat()}}


def test_the_sync_makes_nothing_of_the_entry_and_the_days_dont_list_it(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16), updated=z(w.clock() - timedelta(days=1))))
    activate(w)
    for more in ({}, MOVED, {**MOVED, "recurrence": ["RRULE:FREQ=DAILY;COUNT=3"]}, {"start": {}, "end": {"date": "never"}}):
        w.g.put({**entry(made=w.clock()), **more})
        settle(w, 20)
        assert [e["t"] for e in w.sent[-1]["events"]] == ["Dentist"], more
        assert w.sent[-1]["read"]["me"] and w.sent[-1]["read"]["alerts"], more      # damaged, it holds nothing else back
        assert not any("A note" in str(o) for o in w.ic.events.values()), more     # and no copy on Family
        assert not any("A note" in s.title for s in w.e.last_sources.values()), more


def test_a_changed_day_of_the_entry_is_the_entry_too():
    e = {**entry(), **MOVED, "iCalUID": "x@google.com", "recurrence": ["RRULE:FREQ=DAILY;COUNT=3"]}
    day = {**e, "id": ENTRY + "_20270106T150000Z", "recurringEventId": ENTRY, "originalStartTime": MOVED["start"]}
    day.pop("recurrence")
    unread = set()
    view = {x["id"]: json.dumps(x) for x in (e, day)}
    assert sync_read.expand_personal(view, "me@example.com", NOW - timedelta(days=9999), NOW + timedelta(days=60),
                                     "America/New_York", unreadable=unread) == [] and not unread


class Pages(google_cal.GoogleCalendar):
    """Google's answer to one question about his Gmail calendar."""
    def __init__(self, *items):
        self.items = items

    def _access(self):
        return "t", None

    def _call(self, token, method, url, **kw):
        body = {"kind": "calendar#events", "items": list(self.items)}
        return type("R", (), {"status": 200, "json": lambda _: body})()


def test_a_read_of_his_calendar_between_two_days_leaves_the_entry_out():
    """What the days' feed, his mail's dates and the changes he asks for read (google_cal.events_between, window)."""
    dentist = {"id": "d1", "iCalUID": "d1@google.com", "summary": "Dentist", **MOVED}
    g = Pages({**entry(), **MOVED, "iCalUID": "x@google.com"}, dentist, {"id": ENTRY + "_1", "recurringEventId": ENTRY, **MOVED})
    span = (NOW - timedelta(days=9999), NOW + timedelta(days=60))
    assert [e["id"] for e in g.events_between("me@gmail.com", *span)] == ["d1"]
    assert [o.summary for o in g.window("me@gmail.com", *span).occurrences] == ["Dentist"]


def test_the_feed_of_his_calendar_leaves_the_entry_out():
    lines = lambda uid, title: ["BEGIN:VEVENT", f"UID:{uid}@google.com", "DTSTART:20270106T150000Z", "DTEND:20270106T160000Z",   # noqa: E731
                                f"SUMMARY:{title}", "END:VEVENT"]
    text = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", *lines(ENTRY, "A note"), *lines("d1", "Dentist"), "END:VCALENDAR"]) + "\r\n"
    found = ical.window(text, start=NOW - timedelta(days=9999), end=NOW + timedelta(days=60), tz="America/New_York")
    assert [o.summary for o in found.occurrences] == ["Dentist"] and not found.unreadable


def test_works_busy_times_never_ask_about_the_calendar_the_entry_is_on():
    """Only the work calendar is asked about, from today on; the entry is on his Gmail, on a day long gone, and free."""
    g = Google()
    reader(g).latest(NOW, "America/New_York", 42)
    asked = json.loads(g.queries()[0][3])
    assert [i["id"] for i in asked["items"]] == [WORK.lower()] and asked["timeMin"] > "2027"

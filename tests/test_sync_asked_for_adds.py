"""Harness 0.28.3: a Family event he asked the App to add is a source for the one sync, like any other.

From an empty store, with both real halves together: the real readers (sync_read.py, against the fake iCloud and
Google of test_sync_engine.py), the real classes (sync_classes.py, from judgments stored as meaning.py stores them;
nothing here stands in for its answer), the real planner and the real writers. Family events are written exactly
as the App writes them: an asked-for add by ics_edit.build under calendar_change's "hm-" uid, a copy by caldav's
builders. No network. All names and addresses are invented."""
import json
from datetime import date, datetime, timedelta

from harness import approvals, caldav, calendar_change, effects, ical, ics_edit, meaning, sync_links
from harness import sync_store as ss
from harness.sync_model import FAMILY, PERSONAL
from fake_caldav import FAMILY_PATH
from test_sync_engine import START, TOMORROW, TZ, activate, at, settle, store, timed, w  # noqa: F401

HOME = "10 Home St, Springfield"
SCHOOL = "1 School St, Springfield"
HALL = "7 Hall Rd, Springfield"
CLINIC = "2 Clinic Rd, Springfield"
SCHOOL_UID = "hm-" + "5c" * 16                  # calendar_change._uid's form for an add on Family
DROP, PICK = "Busy (school drop-off)", "Busy (school pickup)"


class Drives:
    """Every drive takes 10 minutes (a quarter hour once rounded up)."""

    def begin(self) -> None:
        pass

    def between(self, origin: str, destination: str) -> float:
        return 10.0


class Places:
    def resolve(self, location: str, find=None) -> tuple[str, bool]:
        return location, False


def wire(w):
    """The engine as installed for him: his home, the school's address, drive times and places."""
    w.e.home_fn, w.e.school_fn = (lambda: HOME), (lambda: SCHOOL)
    w.e.drives, w.e.places = Drives(), Places()


def asked(w, uid: str, title: str, start: datetime, end: datetime, location: str = "", rule: str = "") -> str:
    """An event he asked the App to add to Family, as calendar_change._family_add writes it."""
    path = FAMILY_PATH + uid + ".ics"
    w.ic.seed(path, ics_edit.build(uid, title, start, end, location, rule, TZ, START))
    return path


def judged(w, path: str, *types: str) -> None:
    """The judgment meaning.py's judging would have stored for the Family event at this path (it reads Family
    by itself, whatever the sync does). Stored through meaning.store, under the key meaning.events_of gives."""
    raw = w.ic.events[path][1]
    found = ical.window(raw, start=START - timedelta(days=1), end=START + timedelta(days=60), tz=TZ,
                        fallback_name="Family")
    items = [caldav.Item(occ=o, href=caldav.href_path(path), etag="", data=raw) for o in found.occurrences]
    [ev] = meaning.events_of(items, TZ, w.opt["name"]).values()
    meaning.store(w.ledger, ev, ev.occurrences[0], TZ,
                  meaning.Judgment(tuple(meaning.Rel(t, 0, 60) for t in types), (), False),
                  examples_ver="test", model="test")


def blocks(w) -> list[tuple[str, datetime, datetime]]:
    """The blocks the sync keeps on Gmail: (title, start, end), in time order."""
    return sorted(((b["summary"], datetime.fromisoformat(b["start"]["dateTime"]),
                    datetime.fromisoformat(b["end"]["dateTime"])) for b in w.g.ours().values()),
                  key=lambda x: (x[1], x[0]))


def day(d: int) -> date:
    return date(2026, 12, d)


def test_school_days_he_asked_for_give_both_runs_for_this_week_and_next(w):
    wire(w)
    assert not store(w).source(FAMILY) and not store(w).source(PERSONAL) and store(w).cursor(FAMILY) is None
    # Tuesdays, Thursdays and Fridays, 8:30 to 3:00, with no end: a series he asked Cain to put on Family.
    path = asked(w, SCHOOL_UID, "Maple Room", at(day(1), 8, 30), at(day(1), 15), rule="FREQ=WEEKLY;BYDAY=TU,TH,FR")
    judged(w, path, "transport")
    activate(w)
    # It is Thursday Dec 10 at noon. This week and next end on Sunday Dec 20: today (read a day back), Friday,
    # and next week's Tuesday, Thursday and Friday. Nothing for Dec 22 or after, though the series goes on.
    assert blocks(w) == [x for d in (10, 11, 15, 17, 18) for x in (
        (DROP, at(day(d), 8, 15), at(day(d), 8, 30)), (PICK, at(day(d), 14, 45), at(day(d), 15, 15)))]
    made = [m for m, i in w.g.writes if i.startswith("hs")]
    assert made == ["POST"] * 10
    # Nothing chases anything: the blocks get no copy on Family, and more cycles write nothing more.
    assert list(w.ic.family()) == [path]
    settle(w, 20)
    assert [m for m, i in w.g.writes if i.startswith("hs")] == made
    # A pickup he deletes by hand stays off; the rest stay.
    [bid] = [i for i, b in w.g.ours().items() if b["summary"] == PICK
             and datetime.fromisoformat(b["start"]["dateTime"]) == at(day(15), 14, 45)]
    w.g.cancel(bid)
    settle(w, 5)
    assert len(blocks(w)) == 9 and (PICK, at(day(15), 14, 45), at(day(15), 15, 15)) not in blocks(w)
    assert [(role, d) for role, d, _ in store(w).exceptions()] == [("school_pick", "2026-12-15")]
    # On Monday Dec 21 that week is this week and the week of Dec 28 is next week: their school days get runs,
    # and none after Sunday Jan 3.
    w.clock.t = at(day(21), 0, 5)
    settle(w, 20)
    days = sorted({s.date() for title, s, _ in blocks(w) if title == DROP and s >= at(day(21), 0)})
    assert days == [day(22), day(24), day(25), day(29), day(31), date(2027, 1, 1)]
    assert store(w).mode() == ss.ACTIVE and not w.e.store.open_health()


def test_an_appointment_in_the_way_of_a_school_run_gives_that_run_to_the_other_parent(w):
    """His appointment over drop-off on Tuesday and Friday: pickup only on those days, the appointment's own
    drives as in a world with no school day, and nothing said. A run comes off when an appointment is put
    over it, and comes back when the appointment moves away."""
    wire(w)
    for d in (15, 18):
        w.g.put(timed(f"pt{d}", "Stretch class", at(day(d), 8), at(day(d), 9), location=CLINIC))
    activate(w)
    alone = blocks(w)                                     # the world with no school day
    assert alone == [x for d in (15, 18) for x in (("Busy (drive there)", at(day(d), 7, 45), at(day(d), 8)),
                                                   ("Busy (drive back)", at(day(d), 9), at(day(d), 9, 15)))]
    path = asked(w, SCHOOL_UID, "Maple Room", at(day(1), 8, 30), at(day(1), 15), rule="FREQ=WEEKLY;BYDAY=TU,TH,FR")
    judged(w, path, "transport")
    settle(w, 5)

    def runs() -> list:
        got = blocks(w)
        assert [b for b in got if not b[0].startswith("Busy (school")] == alone, "his own drives never change"
        assert not store(w).open_health(), [h.detail for h in store(w).open_health()]
        return [(t, s.day, s.hour, s.minute) for t, s, _ in got if t.startswith("Busy (school") and s.day >= 15]
    both = [(DROP, 17, 8, 15), (PICK, 17, 14, 45)]
    assert runs() == [(PICK, 15, 14, 45), *both, (PICK, 18, 14, 45)]
    # Tuesday's class moves to end at 8:15, a quarter hour before school: in good time, so both runs are his.
    alone = [("Busy (drive there)", at(day(15), 7), at(day(15), 7, 15)),
             ("Busy (drive back)", at(day(15), 8, 15), at(day(15), 8, 30)), *alone[2:]]
    w.g.edit("pt15", start={"dateTime": at(day(15), 7, 15).isoformat(), "timeZone": TZ},
             end={"dateTime": at(day(15), 8, 15).isoformat(), "timeZone": TZ})
    settle(w, 5)
    # Straight on from the class: the drive back from it is the drive to school.
    alone = [alone[0], *alone[2:]]
    assert runs() == [(DROP, 15, 8, 15), (PICK, 15, 14, 45), *both, (PICK, 18, 14, 45)]
    # An appointment put over Thursday's pickup: that run comes off, the drop-off stays.
    w.g.put(timed("eye", "Eye test", at(day(17), 14, 30), at(day(17), 15, 30), location=CLINIC))
    settle(w, 5)
    eye = [("Busy (drive there)", at(day(17), 14, 15), at(day(17), 14, 30)),
           ("Busy (drive back)", at(day(17), 15, 30), at(day(17), 15, 45))]
    alone = sorted(alone + eye, key=lambda x: (x[1], x[0]))
    assert runs() == [(DROP, 15, 8, 15), (PICK, 15, 14, 45), (DROP, 17, 8, 15), (PICK, 18, 14, 45)]
    # Moved to the morning after drop-off, it is in no run's way: the pickup is back.
    w.g.edit("eye", start={"dateTime": at(day(17), 10).isoformat(), "timeZone": TZ},
             end={"dateTime": at(day(17), 11).isoformat(), "timeZone": TZ})
    settle(w, 5)
    alone = sorted([b for b in alone if b not in eye] + [("Busy (drive there)", at(day(17), 9, 45), at(day(17), 10)),
                                                         ("Busy (drive back)", at(day(17), 11), at(day(17), 11, 15))],
                   key=lambda x: (x[1], x[0]))
    assert runs() == [(DROP, 15, 8, 15), (PICK, 15, 14, 45), *both, (PICK, 18, 14, 45)]
    assert store(w).exceptions() == frozenset()


def request(w, *changes: dict) -> str:
    """One request of his, as the App keeps it."""
    with w.ledger.tx() as db:
        job = w.ledger.made_job(1, "Add it", kind="test", db=db)
        return approvals.create_proposal(w.ledger, job_id=job, effect_type=effects.CALENDAR_CHANGE,
                                         params={"changes": list(changes)}, policy_version="test", ttl_s=600, db=db)


def asked_for(w, *changes: dict) -> list[str]:
    """The fixed id each add of one request is written under."""
    pid = request(w, *changes)
    return [calendar_change.fixed_uid(f"{pid}:{i}", "hm-" if c["calendar"] == "family" else "cm")
            for i, c in enumerate(changes)]


def add(calendar: str, title: str, start: datetime, end: datetime, **more) -> dict:
    return {"op": "add", "calendar": calendar, "title": title, "start": start.isoformat(), "end": end.isoformat(),
            "location": HALL, **more}


def test_an_event_he_asked_for_on_both_calendars_gets_nothing_from_its_family_half(w):
    wire(w)
    six, seven = at(TOMORROW, 18), at(TOMORROW, 19)
    ten, eleven = at(TOMORROW, 10), at(TOMORROW, 11)
    both, gmail = asked_for(w, add("family", "Recital", six, seven), add("gmail", "recital", six, seven))
    [alone] = asked_for(w, add("family", "Art show", ten, eleven))
    judged(w, asked(w, both, "Recital", six, seven, HALL), "presence")
    judged(w, asked(w, alone, "Art show", ten, eleven, HALL), "presence")
    w.g.put(timed(gmail, "recital", six, seven, location=HALL))
    activate(w)
    art = [("Busy (drive there)", at(TOMORROW, 9, 45), ten), ("Busy (family)", ten, eleven),
           ("Busy (drive back)", eleven, at(TOMORROW, 11, 15))]             # on Family alone: a source
    assert blocks(w) == [*art, ("Busy (drive there)", at(TOMORROW, 17, 45), six),   # on both: his Gmail event's
                         ("Busy (drive back)", seven, at(TOMORROW, 19, 15))]        # drives, no "Busy (family)"
    sources = {r.source for r in store(w).owned_in(PERSONAL, live_only=True).values()}
    assert sources == {f"family|{alone}|", f"personal|{gmail}@google.com|"}
    # Renamed and moved on Gmail only: its drives follow it, and the Family half still makes nothing.
    w.g.edit(gmail, summary="Winter recital", start={"dateTime": seven.isoformat(), "timeZone": TZ},
             end={"dateTime": at(TOMORROW, 20).isoformat(), "timeZone": TZ})
    settle(w, 5)
    assert blocks(w) == [*art, ("Busy (drive there)", at(TOMORROW, 18, 45), seven),
                         ("Busy (drive back)", at(TOMORROW, 20), at(TOMORROW, 20, 15))]
    # Taken off Gmail, the Family one stands alone again and is planned like any other.
    w.g.cancel(gmail)
    settle(w, 5)
    assert ("Busy (family)", six, seven) in blocks(w)


def test_two_requests_for_events_with_the_same_details_are_two_events(w):
    """A Family event is never left out for looking like one of his: only one request's two halves are one."""
    wire(w)
    six, seven = at(TOMORROW, 18), at(TOMORROW, 19)
    [fam] = asked_for(w, add("family", "Recital", six, seven))
    [gmail] = asked_for(w, add("gmail", "Recital", six, seven))
    judged(w, asked(w, fam, "Recital", six, seven, HALL), "presence")
    w.g.put(timed(gmail, "Recital", six, seven, location=HALL))
    activate(w)
    assert ("Busy (family)", six, seven) in blocks(w)


def test_which_adds_one_request_links(w):
    six, seven, eight = (at(TOMORROW, h) for h in (18, 19, 20))
    fam, other, gm = asked_for(w, add("family", "Recital", six, seven), add("family", "Dinner", seven, eight),
                               add("gmail", "Recital!", six, seven))
    assert sync_links.asked_on_both(w.ledger) == {fam: gm}
    # Not one title, or not one time: two events, though asked for together.
    asked_for(w, add("family", "Practice", six, seven), add("gmail", "Dentist", six, seven))
    asked_for(w, add("family", "Practice", six, seven), add("gmail", "Practice", six, eight))
    assert sync_links.asked_on_both(w.ledger) == {fam: gm}
    # Offered again, a change keeps the key of its first offer, and so its id: the link is the same.
    pid = request(w, add("family", "Swim", six, seven), add("gmail", "Swim", six, seven))
    with w.ledger.tx() as db:
        w.ledger.set_meta(f"calendar_change_keys:{pid}", json.dumps(["first:3", "first:4"]), db)
    assert sync_links.asked_on_both(w.ledger) == {
        fam: gm, calendar_change.fixed_uid("first:3", "hm-"): calendar_change.fixed_uid("first:4", "cm")}


def test_last_weeks_run_stays_as_it_is_when_a_new_week_starts(w):
    """A Sunday school day: on the Monday its runs are of last week. They stay where they are while the sync
    reads that day, and none is made for it anew."""
    wire(w)
    sunday = at(day(13), 8, 30)
    path = asked(w, SCHOOL_UID, "Maple Room", sunday, at(day(13), 15))
    judged(w, path, "transport")
    activate(w)
    mine = [(DROP, at(day(13), 8, 15), sunday), (PICK, at(day(13), 14, 45), at(day(13), 15, 15))]
    assert blocks(w) == mine
    before = list(w.g.writes)
    w.clock.t = at(day(14), 0, 5)
    settle(w, 5)
    assert blocks(w) == mine and [x for x in w.g.writes[len(before):] if x[1].startswith("hs")] == []


def test_copies_and_test_events_stay_the_apps_own_and_an_asked_for_add_is_a_source(w):
    """None of these is judged. A source not judged yet, in work hours, shows as "maybe busy"; a copy the App
    derived (hx-, hs-) and a test event of its own never do, so no block is ever made from a block."""
    wire(w)
    s, e = at(TOMORROW, 10), at(TOMORROW, 11)
    w.ic.seed(FAMILY_PATH + "old.ics", caldav.build_copy_ics("hx-" + "d4" * 16, "Sam - Dentist", s, e, START))
    w.ic.seed(FAMILY_PATH + "new.ics", caldav.build_sync_ics("hs-" + "e5" * 16, "copy|k", "Sam - PT", s, e, START))
    test = asked(w, "hm-" + "f6" * 16, "Smoke test: Lunch", s, e)
    w.ic.seed(test, w.ic.events[test][1].replace("END:VEVENT", "X-HARNESS-SMOKE:ab12\r\nEND:VEVENT", 1))
    activate(w)
    assert blocks(w) == []
    asked(w, "hm-" + "07" * 16, "Book fair", at(TOMORROW, 13), at(TOMORROW, 14))
    settle(w, 5)
    assert blocks(w) == [("Maybe busy (family)", at(TOMORROW, 13), at(TOMORROW, 14))]

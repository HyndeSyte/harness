"""Harness 0.28.3: a Family event he asked the App to add is a source for the one sync, like any other.

From an empty store, with both real halves together: the real readers (sync_read.py, against the fake iCloud and
Google of test_sync_engine.py), the real classes (sync_classes.py, from judgments stored as meaning.py stores them;
nothing here stands in for its answer), the real planner and the real writers. Family events are written exactly
as the App writes them: an asked-for add by ics_edit.build under calendar_change's "hm-" uid, a copy by caldav's
builders. No network. All names and addresses are invented."""
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

import pytest

from harness import caldav, ical, ics_edit, meaning, sync_plan
from harness import sync_store as ss
from harness.sync_model import FAMILY, PERSONAL, SCHOOL_DROP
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
        (DROP, at(day(d), 8, 15), at(day(d), 8, 45)), (PICK, at(day(d), 14, 45), at(day(d), 15, 15)))]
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


def test_an_event_asked_for_on_both_calendars_hides_neither(w):
    wire(w)
    six, seven = at(TOMORROW, 18), at(TOMORROW, 19)
    uid = "hm-" + "a1" * 16
    judged(w, asked(w, uid, "Recital", six, seven, HALL), "presence")
    w.g.put(timed("cm" + "c3" * 16, "Recital", six, seven, location=HALL))
    activate(w)
    assert sorted(blocks(w)) == sorted([("Busy (drive there)", at(TOMORROW, 17, 45), six), ("Busy (family)", six, seven),
                                        ("Busy (drive back)", seven, at(TOMORROW, 19, 15))])


def test_a_school_run_he_cant_do_both_of_is_said_once(w):
    """Two schools 10 minutes apart with 5 minutes between. One message, however often the sync runs, and none
    again when the problem goes away for a while (a drive time that failed to look up) and comes back."""
    wire(w)
    for uid, title, s, e, where in ((SCHOOL_UID, "Maple Room", (8, 30), (15, 0), SCHOOL),
                                    ("hm-" + "6d" * 16, "Oak <Room>", (8, 35), (16, 0), CLINIC)):
        judged(w, asked(w, uid, title, at(day(15), *s), at(day(15), *e), where), "transport")
    activate(w)
    notices = [t for t in w.told if "school run" in t]
    assert len(notices) == 1 and "the drop-off for Oak &lt;Room&gt; on Tue Dec 15 at 8:35 AM" in notices[0]
    assert [b[:2] for b in blocks(w) if b[0] == DROP] == [(DROP, at(day(15), 8, 15))]
    settle(w, 20)
    real = w.e.drives
    w.e.drives = None                                     # no drive time for a while: nothing to compare
    settle(w, 20)
    w.e.drives = real
    settle(w, 20)
    assert [t for t in w.told if "school run" in t] == notices
    # He takes the first one off by hand: the later one goes on, and nothing more is said.
    [bid] = [i for i, b in w.g.ours().items() if b["summary"] == DROP]
    w.g.cancel(bid)
    settle(w, 20)
    assert [b[:2] for b in blocks(w) if b[0] == DROP] == [(DROP, at(day(15), 8, 20))]
    assert [t for t in w.told if "school run" in t] == notices


def seeded_as_0_28_3(w, monkeypatch, d: int):
    """A school day whose two runs are on Gmail as Harness 0.28.3 wrote them: the drop-off block from 8:15 to the
    school day's start at 8:30, and the pickup. The planner itself is not touched: what it plans is written by
    the real writers with the drop-off's end set to that recorded time, so the block, its id and the store's row
    for it are the ones 0.28.3 left. Gives the ids on Gmail and the number of writes so far."""
    path = asked(w, SCHOOL_UID, "Maple Room", at(day(d), 8, 30), at(day(d), 15))
    judged(w, path, "transport")
    plan = sync_plan.plan

    def as_recorded(world, **kw):
        out = plan(world, **kw)
        for key, want in list(out.wants.items()):
            if want.role == SCHOOL_DROP:
                out.wants[key] = replace(want, end=at(day(d), 8, 30).astimezone(timezone.utc))
        return out

    with monkeypatch.context() as m:
        m.setattr(sync_plan, "plan", as_recorded)
        activate(w)
        assert blocks(w) == [(DROP, at(day(d), 8, 15), at(day(d), 8, 30)), (PICK, at(day(d), 14, 45), at(day(d), 15, 15))]
    assert sync_plan.plan is plan
    return set(w.g.ours()), len(w.g.writes)


@pytest.mark.parametrize("d,later", [
    (15, None),                    # a day still to come
    (10, None),                    # today, its drop-off already over (it is noon)
    (11, (12, 9, 0)),              # yesterday, still read (the sync reads a day back)
    (13, (14, 0, 5)),              # a Sunday of last week, on the Monday: kept, and followed while it is read
])
def test_a_drop_off_block_from_before_the_update_gets_the_drive_home_in_place(w, monkeypatch, d, later):
    """0.28.3 ended the block at the school. After the update every such block the sync still reads is lengthened,
    once, in place: none is taken off and made anew, the pickup is not touched, and nothing more is written after."""
    wire(w)
    ids, before = seeded_as_0_28_3(w, monkeypatch, d)
    if later:
        w.clock.t = at(day(later[0]), *later[1:])
    w.e = w.make()                                                   # the restart the update brings
    wire(w)
    settle(w, 20)
    pick = (PICK, at(day(d), 14, 45), at(day(d), 15, 15))
    assert blocks(w) == [(DROP, at(day(d), 8, 15), at(day(d), 8, 45)), pick] and set(w.g.ours()) == ids
    [drop] = [i for i, b in w.g.ours().items() if b["summary"] == DROP]
    wrote = [x for x in w.g.writes[before:] if x[1].startswith("hs")]
    assert [i for _, i in wrote] == [drop] and wrote[0][0] in ("PUT", "PATCH")
    settle(w, 20)
    assert [x for x in w.g.writes[before:] if x[1].startswith("hs")] == wrote


def test_a_drop_off_block_of_a_day_no_longer_read_is_never_lengthened(w, monkeypatch):
    """The sync reads a day back and no further, and takes its blocks of an older day off, as it always has. So
    a 0.28.3 drop-off block older than that when the update comes is not planned again: it is never written
    longer, and no short one is left behind either."""
    wire(w)
    ids, before = seeded_as_0_28_3(w, monkeypatch, 10)
    w.clock.t = at(day(14), 9)                                       # four days on
    w.e = w.make()
    wire(w)
    settle(w, 20)
    wrote = [x for x in w.g.writes[before:] if x[1].startswith("hs")]
    assert blocks(w) == [] and sorted(wrote) == sorted(("DELETE", i) for i in ids)


def test_last_weeks_run_stays_as_it_is_when_a_new_week_starts(w):
    """A Sunday school day: on the Monday its runs are of last week. They stay where they are while the sync
    reads that day, and none is made for it anew."""
    wire(w)
    sunday = at(day(13), 8, 30)
    path = asked(w, SCHOOL_UID, "Maple Room", sunday, at(day(13), 15))
    judged(w, path, "transport")
    activate(w)
    mine = [(DROP, at(day(13), 8, 15), at(day(13), 8, 45)), (PICK, at(day(13), 14, 45), at(day(13), 15, 15))]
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

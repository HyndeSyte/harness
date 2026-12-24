"""Harness 0.28.3: a Family event he asked the App to add is a source for the one sync, like any other.

From an empty store, with both real halves together: the real readers (sync_read.py, against the fake iCloud and
Google of test_sync_engine.py), the real classes (sync_classes.py, from judgments stored as meaning.py stores them;
nothing here stands in for its answer), the real planner and the real writers. Family events are written exactly
as the App writes them: an asked-for add by ics_edit.build under calendar_change's "hm-" uid, a copy by caldav's
builders. No network. All names and addresses are invented."""
import json
from datetime import date, datetime, timedelta

from harness import caldav, google_cal, ical, ics_edit, meaning, sync_plan
from harness import sync_store as ss
from harness.sync_model import FAMILY, PERSONAL
from harness.sync_engine import RUN_OFF_SAID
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


def kind(b) -> str:
    """What a block is for, in the old words: these tests are about when each is there, not its name."""
    return sync_plan.PLAIN_TITLES[google_cal.sync_role(b)]


def blocks(w) -> list[tuple[str, datetime, datetime]]:
    """The blocks the sync keeps on Gmail: (what it is for, start, end), in time order."""
    return sorted(((kind(b), datetime.fromisoformat(b["start"]["dateTime"]),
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
    [bid] = [i for i, b in w.g.ours().items() if kind(b) == PICK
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
    [bid] = [i for i, b in w.g.ours().items() if kind(b) == DROP]
    w.g.cancel(bid)
    settle(w, 20)
    assert [b[:2] for b in blocks(w) if b[0] == DROP] == [(DROP, at(day(15), 8, 20))]
    assert [t for t in w.told if "school run" in t] == notices


def test_a_run_left_off_every_week_is_said_once_until_it_changes(w):
    """Two schools too close together on Tuesdays and Thursdays. Said in the first week, and not at midnight when
    a new week comes into view, nor that morning, nor for weeks. A new time is said, in the morning."""
    wire(w)
    other = "hm-" + "6d" * 16
    for uid, title, start in ((SCHOOL_UID, "Maple Room", 30), (other, "Oak Room", 35)):
        judged(w, asked(w, uid, title, at(day(1), 8, start), at(day(1), 15 + (uid == other)),
                        SCHOOL if uid == SCHOOL_UID else CLINIC, rule="FREQ=WEEKLY;BYDAY=TU,TH"), "transport")
    activate(w)
    [first] = [t for t in w.told if "school run" in t]
    assert first.count("I left one school run off") == 2
    assert "on Tue Dec 15 at 8:35 AM" in first and "on Thu Dec 17 at 8:35 AM" in first
    assert first.endswith("If one is left off again in a later week, I'll only say so if something about it changed.")
    # What the version before kept, the whole message with its date, counts as said too.
    w.ledger.set_meta(RUN_OFF_SAID, json.dumps({t: w.clock().isoformat() for t in first.split("\n\n")[:2]}))
    for d in (14, 21, 28):
        w.clock.t = at(day(d), 0, 5)
        settle(w, 10)
        w.clock.t = at(day(d), 7, 5)
        settle(w, 10)
    assert [t for t in w.told if "school run" in t] == [first]
    judged(w, asked(w, "hm-" + "7e" * 16, "Elm Room", at(day(31), 8, 36), at(day(31), 17), CLINIC), "transport")
    w.clock.t = at(day(28), 23)
    settle(w, 10)
    assert [t for t in w.told if "school run" in t] == [first]
    w.clock.t = at(day(29), 7, 5)
    settle(w, 10)
    [_, new] = [t for t in w.told if "school run" in t]
    assert new.count("I left one school run off") == 1 and "Elm Room on Thu Dec 31 at 8:36 AM" in new


def test_a_drop_off_block_from_before_the_update_gets_the_drive_home_in_place(w, monkeypatch):
    """0.28.3 ended the block at the school. After the update the same blocks are lengthened, once each: none is
    taken off and made anew, and the pickups are not touched."""
    wire(w)
    path = asked(w, SCHOOL_UID, "Maple Room", at(day(15), 8, 30), at(day(15), 15))
    judged(w, path, "transport")
    legs = sync_plan._legs

    def as_before(out, stop, zone):
        if stop.kind == sync_plan.DROP:
            stop.back = 0
        legs(out, stop, zone)

    with monkeypatch.context() as m:
        m.setattr(sync_plan, "_legs", as_before)
        activate(w)
        pick = (PICK, at(day(15), 14, 45), at(day(15), 15, 15))
        assert blocks(w) == [(DROP, at(day(15), 8, 15), at(day(15), 8, 30)), pick]
        ids, before = set(w.g.ours()), len(w.g.writes)
    w.e = w.make()                                                   # the restart the update brings
    wire(w)
    settle(w, 20)
    assert blocks(w) == [(DROP, at(day(15), 8, 15), at(day(15), 8, 45)), pick] and set(w.g.ours()) == ids
    [drop] = [i for i, b in w.g.ours().items() if kind(b) == DROP]
    wrote = [x for x in w.g.writes[before:] if x[1].startswith("hs")]
    assert [i for _, i in wrote] == [drop] and wrote[0][0] in ("PUT", "PATCH")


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


OAK_UID = "hm-" + "6d" * 16


def clash(w, first: datetime, second: datetime, *, uids=(SCHOOL_UID, OAK_UID), rule: str = "") -> None:
    """Maple Room at the school at `first`, Oak Room at the clinic at `second`: two school runs, 10 minutes apart."""
    for uid, title, start, where in ((uids[0], "Maple Room", first, SCHOOL), (uids[1], "Oak Room", second, CLINIC)):
        judged(w, asked(w, uid, title, start, start.replace(hour=15), where, rule=rule), "transport")


def runs_said(w) -> list[str]:
    return [t for t in w.told if "school run" in t]


def test_a_school_run_clash_before_seven_is_said_at_night_and_a_later_one_waits_for_the_morning(w):
    """Added at 11 PM: a 6:50 and a 6:55 AM run, so he must be on the road by 6:45. Said at once. One whose runs are
    at 8:30 and 8:35 can wait for the morning."""
    wire(w)
    activate(w)
    w.clock.t = at(day(14), 23)
    clash(w, at(day(15), 6, 50), at(day(15), 6, 55))
    clash(w, at(day(16), 8, 30), at(day(16), 8, 35), uids=("hm-" + "8a" * 16, "hm-" + "9b" * 16))
    settle(w, 10)
    [said] = runs_said(w)
    assert "Oak Room on Tue Dec 15 at 6:55 AM" in said and "Dec 16" not in said
    w.clock.t = at(day(15), 6, 50)
    settle(w, 3)
    assert len(runs_said(w)) == 1
    w.clock.t = at(day(15), 7, 1)
    settle(w, 3)
    assert "Oak Room on Wed Dec 16 at 8:35 AM" in runs_said(w)[1]


def test_a_weekly_run_is_said_each_time_its_words_change_even_back_to_the_first(w):
    """A, then B, then A again within 30 days: told three times. The left-off run's own event never changes; the
    one it gives way to moves."""
    wire(w)
    weekly = "FREQ=WEEKLY;BYDAY=TU"
    clash(w, at(day(1), 8, 30), at(day(1), 8, 35), rule=weekly)
    activate(w)
    for minute in (28, 30):
        judged(w, asked(w, SCHOOL_UID, "Maple Room", at(day(1), 8, minute), at(day(1), 15), SCHOOL, rule=weekly),
               "transport")
        settle(w, 10)
    said = runs_said(w)
    assert [("Maple Room at 8:30 AM" in t, "Maple Room at 8:28 AM" in t) for t in said] == [
        (True, False), (False, True), (True, False)]
    assert all(t.endswith("I'll only say so if something about it changed.") for t in said)


def test_a_one_off_clash_like_a_weekly_one_is_still_said(w):
    """A weekly clash on Tuesdays, told. A one-off one the next Tuesday in the same words but for the date is another
    run: told too, and without the line about later weeks."""
    wire(w)
    clash(w, at(day(15), 8, 30), at(day(15), 8, 35), rule="FREQ=WEEKLY;BYDAY=TU;COUNT=1")
    clash(w, at(day(22), 8, 30), at(day(22), 8, 35), uids=("hm-" + "8a" * 16, "hm-" + "9b" * 16))
    activate(w)
    [weekly] = runs_said(w)
    assert "Dec 15" in weekly and weekly.endswith("only say so if something about it changed.")
    w.clock.t = at(day(14), 7, 5)                       # the week of the 21st is next week: the one-off is in view
    settle(w, 10)
    [_, once] = runs_said(w)
    assert "Oak Room on Tue Dec 22 at 8:35 AM" in once and "later week" not in once


def test_a_left_off_run_whose_line_failed_to_send_is_said_next_cycle_once(w):
    wire(w)
    activate(w)
    sent = []

    def send(text):
        if "school run" in text and not sent:
            sent.append(text)
            raise OSError("Discord didn't answer")
        w.told.append(text)
    w.e.notify = send
    clash(w, at(day(15), 8, 30), at(day(15), 8, 35))
    settle(w, 10)
    [said] = runs_said(w)
    assert said == sent[0]

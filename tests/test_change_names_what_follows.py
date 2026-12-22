"""A change he asks for reaches his other calendars through the one sync, and the answer names them. Named by the
title its copy carries on Family, it is his Gmail event that changes, never the copy. Names invented."""
import json
from datetime import datetime, timedelta

import pytest

from harness import caldav, family_copy, sync_read
from harness.calendar_change import Part, Refuse, Unclear
from harness.sync_store import ACTIVE, MODE, OFF, OwnedRow, SyncStore
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from test_calendar_change import NY, ONE, change, r  # noqa: F401

EVENT, COPY, DAY = "eventa1", "Alex - Dr Reed", "2026-12-01"
PATH = FAMILY_PATH + "one-off.ics"
WORK = "so does your work calendar, if it's in work hours."


def at(hour, day=1):
    return datetime(2026, 12, day, hour, tzinfo=NY)


def owned(r, src, cal, role, title, start, end, href=""):
    store = SyncStore(r.ledger)
    store.set_mode(ACTIVE)
    key = f"{role}|{src.key}|"
    store.upsert_owned(OwnedRow(key, cal, href or f"id-{role}", href, '"1"', 0, role, title, start, end, False, src.key,
                                start.date().isoformat(), "live", "", "h"))


def on_gmail(r, uid=EVENT, start=at(14), title="Dr Reed", **more):
    r.gmail.events[uid] = {"id": uid, "iCalUID": f"{uid.split('_')[0]}@google.com", "etag": '"1"', "status": "confirmed",
                           "summary": title, "organizer": {"email": "owner@gmail.com", "self": True},
                           "start": {"dateTime": start.isoformat()}, "end": {"dateTime": (start + timedelta(hours=1)).isoformat()},
                           **more}
    [src] = [s for s in sync_read.expand_personal({k: json.dumps(v) for k, v in r.gmail.events.items()}, "owner@gmail.com",
                                                  at(0), at(23, 28), "America/New_York") if s.ext_id == uid]
    return src


def copied(r, src, title=COPY, start=at(14), uid="hs-" + "a1" * 16, role="copy"):
    """The sync's copy on Family, and its record of it."""
    path, end = f"{FAMILY_PATH}{uid}.ics", start + timedelta(hours=1)
    r.icloud.seed(path, caldav.build_sync_ics(uid, f"{role}|{src.key}|", title, start, end, r.ledger.now(), "5 Main St"))
    owned(r, src, "family", role, title, start, end, path)
    return path


def move(calendar, title, day=DAY, hour=16):
    s = datetime.fromisoformat(f"{day}T{hour}:00:00-05:00")
    return change(calendar, "move", title, day, s.isoformat(), (s + timedelta(hours=1)).isoformat())


def family_writes(r):
    return [x[0] for x in r.icloud.log if x[0] in ("PUT", "DELETE")]


@pytest.mark.parametrize("calendar", ["family", "gmail"])
@pytest.mark.parametrize("title", [COPY, "Dr Reed"])
def test_a_copy_he_names_means_his_gmail_event(r, calendar, title):
    path = copied(r, on_gmail(r))
    before = r.icloud.events[path]
    r.tell(move(calendar, title))
    assert r.gmail.events[EVENT]["start"]["dateTime"].startswith("2026-12-01T16:00"), r.texts()[-1]
    assert r.icloud.events[path] == before and family_writes(r) == []
    assert f"\u201c{COPY}\u201d on Family follows in a few minutes; {WORK}" in r.texts()[-1]


def seed(r, path, title, start, uid, marks=""):
    end = start + timedelta(hours=1)
    ics = caldav.build_copy_ics(uid, title, start, end, r.ledger.now())
    r.icloud.seed(path, ics.replace("X-HARNESS-OWNED:1\r\n", marks))


def test_another_event_at_a_copys_address_is_its_own(r):
    src = on_gmail(r)
    path = copied(r, src)                                            # the record still says live
    seed(r, path, "Bake sale", at(9), "bake@example.com")
    r.tell(move("gmail", "Bake sale", hour=11))
    assert r.gmail.log == [] and "copy of a Gmail event" not in r.texts()[-1]
    r.tell(move("family", "Bake sale", hour=11))
    assert r.gmail.log == [] and family_writes(r) == ["PUT"]


def lose_record(r):
    with r.ledger.tx() as db:
        db.execute("DELETE FROM sync_owned")


def test_a_copy_without_its_record_is_still_the_syncs(r):
    path = copied(r, on_gmail(r))
    lose_record(r)
    r.tell(move("family", COPY))                                     # its own mark names his Gmail event
    assert r.gmail.events[EVENT]["start"]["dateTime"].startswith("2026-12-01T16:00") and family_writes(r) == []
    r.gmail.events.clear()
    for ask in (move("family", COPY, hour=17), change("family", title=COPY, dates=DAY)):
        r.tell(ask)
        assert path in r.icloud.events and family_writes(r) == [] and "copy of a Gmail event" in r.texts()[-1]


@pytest.mark.parametrize("uid, marks", [
    ("hs-" + "a1" * 16, ""), ("other@example.com", "X-HARNESS-OWNED:1\r\nX-HARNESS-SYNC-KEY:copy|personal|x|\r\n")])
def test_half_of_a_copys_marks_is_never_changed_as_a_family_event(r, uid, marks):
    seed(r, PATH, "Alex - Lunch", at(14), uid, marks)
    r.tell(move("family", "Lunch"))
    assert family_writes(r) == [] and "copy of a Gmail event" in r.texts()[-1]


@pytest.mark.parametrize("title", ["the 2:00 Dr Reed", "the 2:00 Alex - Dr Reed", "the 4:00 Dr Reed", "Dr Reed"])
def test_between_a_move_and_its_copy_either_time_is_that_event(r, title):
    copied(r, on_gmail(r, start=at(16)))                             # Gmail at 4, its copy still at 2
    seed(r, PATH, "Dr Reed's school talk", at(14, 2), "talk@example.com")
    r.tell(move("family", title, hour=18))
    assert r.gmail.events[EVENT]["start"]["dateTime"].startswith("2026-12-01T18:00"), r.texts()[-1]
    assert family_writes(r) == []


def test_a_copy_left_on_the_old_day_is_not_taken_for_a_family_event_like_it(r):
    copied(r, on_gmail(r, start=at(14, 3)), start=at(14))            # Gmail moved to Dec 3; the copy is still on Dec 1
    seed(r, PATH, "Dr Reed", at(9), "hers@example.com")
    r.tell(move("family", "Dr Reed"))
    assert family_writes(r) == [] and r.gmail.log == [], r.texts()[-1]
    r.tell(move("family", COPY))
    assert family_writes(r) == [] and "copy of a Gmail event" in r.texts()[-1]


def asked(r, c):
    with pytest.raises(Unclear) as why:
        r.cc._plan(c, "k")
    return str(why.value), why.value.events


@pytest.mark.parametrize("op", ["move", "remove"])
def test_a_copy_is_never_a_choice_of_its_own(r, op):
    """Asked which, he is offered the Gmail event, also while its copy is still on the day it moved from."""
    def named(title, calendar="family"):
        return move(calendar, title) if op == "move" else change(calendar, title=title, dates=DAY)
    path = copied(r, on_gmail(r, start=at(14, 3)), start=at(14))
    seed(r, PATH, "Dr Reed's talk", at(9), "hers@example.com")
    hers, his = "family:hers@example.com:", f"gmail:{EVENT}:{EVENT}"
    words, events = asked(r, named("Reed"))
    assert "Dr Reed at 2:00, now on Dec 3 (Gmail and Family)" in words and COPY not in words
    assert sorted(events) == [hers, his]
    words, events = asked(r, named("Bake sale"))
    assert COPY not in words and sorted(events) == [hers, his]
    on_gmail(r)                                                      # back on the copy's day: one event, said once
    for title in ("Reed", "Bake sale"):
        words, events = asked(r, named(title))
        assert "Dr Reed at 2:00 (Gmail and Family)" in words and COPY not in words and sorted(events) == [hers, his]
    r.gmail.events.clear()                                           # no event to find: refused, never offered
    with pytest.raises(Refuse, match="copy of a Gmail event") as why:
        r.cc._plan(named("Reed"), "k")
    assert not isinstance(why.value, Unclear)
    words, events = asked(r, named("Bake sale"))
    assert COPY not in words and events == [hers] and path in r.icloud.events


def test_a_copy_on_another_day_that_fits_better_is_asked_as_its_event(r):
    copied(r, on_gmail(r, start=at(14, 3)), title="Dr Reed", start=at(14, 3))
    seed(r, PATH, "Dr Reed's talk", at(9), "hers@example.com")
    _, events = asked(r, move("family", "Dr Reed"))
    assert events == ["family:hers@example.com:", f"gmail:{EVENT}:{EVENT}"]


def test_a_removal_names_the_copy_that_goes_and_a_lone_copy_is_left(r):
    path = copied(r, on_gmail(r))
    r.tell(change("family", title=COPY, dates=DAY))
    assert r.gmail.events[EVENT]["status"] == "cancelled" and path in r.icloud.events and family_writes(r) == []
    assert "on Family follows" in r.texts()[-1]
    r.tell(change("family", title=COPY, dates=DAY))                  # the sync hasn't read it gone yet
    assert path in r.icloud.events and family_writes(r) == [] and "copy of a Gmail event" in r.texts()[-1]


def test_one_day_of_a_series_names_that_days_copy(r):
    for n in (1, 2):
        uid = f"pt_202612{n:02d}T190000Z"
        src = on_gmail(r, uid, at(14, n), "PT", recurringEventId="pt", originalStartTime={"dateTime": at(14, n).isoformat()})
        copied(r, src, f"Alex - PT {n}", at(14, n), f"hs-{n:032d}")
    r.tell(move("gmail", "PT", "2026-12-02"))
    assert r.gmail.log[0][1] == "pt_20261202T190000Z"
    assert "\u201cAlex - PT 2\u201d on Family" in r.texts()[-1] and "PT 1" not in r.texts()[-1]


def oil(r, *blocks):
    r.icloud.seed(PATH, ONE)
    [src] = sync_read.expand_family({PATH: ONE}, at(0), at(23), "America/New_York")
    for role, title in blocks:
        owned(r, src, "personal", role, title, at(10), at(11))


def test_a_family_event_names_its_blocks_on_gmail_and_work(r):
    oil(r, ("attend", "Oil change"), ("drive_there", "Drive to Oil change"))
    r.tell(move("family", "Oil change"))
    assert family_writes(r) == ["PUT"] and r.gmail.log == []
    assert ("\u201cOil change\u201d on Gmail and \u201cDrive to Oil change\u201d on Gmail follow in a few minutes; "
            + WORK) in r.texts()[-1]


def test_a_block_shown_free_does_not_reach_work(r):
    oil(r, ("maybe", "Maybe: Oil change"))
    r.tell(change("family", title="Oil change", dates=DAY))
    assert "\u201cMaybe: Oil change\u201d on Gmail follows in a few minutes." in r.texts()[-1]


def test_nothing_is_promised_for_a_write_refused_or_a_sync_that_is_off(r):
    oil(r, ("attend", "Oil change"))
    r.icloud.force_status = 403
    r.tell(move("family", "Oil change"))
    assert "follow" not in r.texts()[-1]
    r.icloud.force_status = None
    SyncStore(r.ledger).set_mode(OFF)
    r.tell(move("family", "Oil change"))
    assert "Moved" in r.texts()[-1] and "follow" not in r.texts()[-1]


@pytest.mark.parametrize("title", [COPY, "Dr Reed"])
def test_with_the_sync_off_he_is_told_the_copy_stays(r, title):
    path = copied(r, on_gmail(r))
    SyncStore(r.ledger).set_mode(OFF)
    before = r.icloud.events[path]
    r.tell(move("family", title))
    assert r.gmail.events[EVENT]["start"]["dateTime"].startswith("2026-12-01T16:00") and r.icloud.events[path] == before
    assert f"\u201c{COPY}\u201d on Family stays as it is while the calendar sync is off." in r.texts()[-1]
    r.gmail.events.clear()
    r.tell(move("family", COPY, hour=17))
    assert "copy won't change by itself while the calendar sync is off" in r.texts()[-1]
    assert "follows" not in r.texts()[-1] and r.icloud.events[path] == before


def test_a_lone_blocks_refusal_promises_nothing_with_the_sync_off(r):
    on_gmail(r, "hs" + "a1" * 16, title="Oil change",
             extendedProperties={"private": {"harness": "onesync", "sync_key": "attend|family|x||"}})
    for mode, said in ((ACTIVE, "the block follows"), (OFF, "block won't change by itself while the calendar sync is off")):
        SyncStore(r.ledger).set_mode(mode)
        r.tell(move("gmail", "Oil change"))
        assert said in r.texts()[-1] and r.gmail.log == []


def test_an_old_copiers_copy_with_no_record_left_is_never_changed_itself(r):
    src = on_gmail(r)
    [g] = [f for f in r.cc._read("gmail", [at(1).date()])[0] if f.series == EVENT]
    for uid, known in ((family_copy._uid(r.cc._copy_key(g)), True), ("hx-" + "c3" * 16, False)):
        path = f"{FAMILY_PATH}{uid}.ics"
        r.icloud.seed(path, caldav.build_copy_ics(uid, COPY, at(14), at(15), r.ledger.now()))
        r.tell(move("family", COPY))
        assert family_writes(r) == [] and path in r.icloud.events
        assert r.gmail.events[EVENT]["start"]["dateTime"].startswith("2026-12-01T16:00" if known else "2026-12-01T14:00")
        assert known or "copy of a Gmail event" in r.texts()[-1]
        del r.icloud.events[path]
        r.gmail.events[EVENT].update(src and {"start": {"dateTime": at(14).isoformat()}, "end": {"dateTime": at(15).isoformat()}})


def test_an_event_he_asked_to_add_to_family_is_no_copy(r):
    uid = caldav.uid_for("p1")
    r.icloud.seed(PATH, caldav.build_ics(uid, {"title": "Picnic", "start": at(14).isoformat(), "end": at(15).isoformat()},
                                         r.ledger.now()))
    r.tell(move("family", "Picnic"))
    assert family_writes(r) == [] and "copy of a Gmail event" in r.texts()[-1]         # nothing says it's his
    r.ledger.db.execute("PRAGMA foreign_keys=OFF")
    with r.ledger.tx() as db:
        db.execute("INSERT INTO family_adds(proposal_id, job_id, uid, state, created_at, updated_at)"
                   " VALUES('p1', 'j1', ?, 'done', '', '')", (uid,))
    r.tell(move("family", "Picnic"))
    assert family_writes(r) == ["PUT"]


BLOCK = "Alex - Boston (out Tue 9:00 AM ZZ 101)"


def trip(r, *flights):
    """A stay of Dec 1 to 4 and its flights on Gmail, and the one block for them on Family."""
    src = on_gmail(r, "stay", title="Stay at Harbor Inn", start=at(9))
    r.gmail.events["stay"].update(start={"date": "2026-12-01"}, end={"date": "2026-12-05"})
    for n, day in enumerate(flights):
        on_gmail(r, f"flight{n}", at(9, day), f"Flight to {'Boston' if day == 1 else 'Fernhill'} (ZZ 10{n})")
    uid, d = "hs-" + "a1" * 16, at(0).date()
    path = f"{FAMILY_PATH}{uid}.ics"
    r.icloud.seed(path, caldav.build_sync_ics(uid, f"trip|{src.key}|", BLOCK, d, d + timedelta(days=4), r.ledger.now()))
    owned(r, src, "family", "trip", BLOCK, at(0), at(0, 5), path)


def gone(r):
    return [k for k, e in r.gmail.events.items() if e["status"] == "cancelled"]


@pytest.mark.parametrize("calendar", ["family", "gmail"])
@pytest.mark.parametrize("flights", [(1, 4), (1,), (4,)])
def test_a_trip_block_with_several_events_behind_it_is_asked(r, calendar, flights):
    trip(r, *flights)
    days = "2026-12-01,2026-12-02,2026-12-03,2026-12-04"
    r.tell(change(calendar, title="Alex - Boston", dates=days))
    assert gone(r) == [] and r.gmail.log == [] and family_writes(r) == []
    text = r.texts()[-1]
    assert "more than one event on Gmail" in text and "Stay at Harbor Inn on" in text and "Which one?" in text
    assert text.count("Flight to") == len(flights)
    r.tell(change(calendar, title="Stay at Harbor Inn", dates=days))              # named itself, it is that one
    assert gone(r) == ["stay"]


def test_a_trip_block_with_one_event_behind_it_goes_with_it(r):
    trip(r)
    r.tell(change("family", title="Alex - Boston", dates="2026-12-01,2026-12-02,2026-12-03,2026-12-04"))
    assert gone(r) == ["stay"] and family_writes(r) == []


def test_nothing_is_promised_when_the_sync_is_turned_off_before_the_answer(r):
    oil(r, ("attend", "Oil change"))
    real = r.cc._fold_failed

    def off(*a):                                                     # as the answer is written
        r.ledger.set_meta(MODE, OFF, r.ledger.db)
        return real(*a)
    r.cc._fold_failed = off
    r.tell(move("family", "Oil change"))
    assert family_writes(r) == ["PUT"] and "Moved" in r.texts()[-1] and "follow" not in r.texts()[-1]


def test_what_follows_is_kept_with_the_changes_record(r):
    oil(r, ("attend", "Oil change"))
    [part], _ = r.cc._plan_all({"changes": [{"every": "", "kind": "", **move("family", "Oil change")}]}, "p1")
    kept = json.loads(json.dumps(r.cc._part_record(part)))
    assert kept["follows"] == [["Oil change", "Gmail", True]]


def test_a_copy_changed_with_the_event_is_not_said_to_follow_too(r):
    path = copied(r, on_gmail(r))
    [f] = [x for x in r.cc._read("gmail", [at(1).date()])[0] if x.series == EVENT]
    part = Part("", "", [], found=f)
    assert [x[0] for x in r.cc._follows(part)] == [COPY]
    f.copies = [x for x in r.cc._read("family", [at(1).date()])[0] if x.raw.href.endswith(path.rsplit("/", 1)[-1])]
    assert len(f.copies) == 1 and r.cc._follows(part) == []

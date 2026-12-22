"""The one sync's readers (sync_read.py): Google by sync token, iCloud by ctag and sync-collection,
and the stored view expanded into occurrences. All names and addresses are invented."""
import json
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from harness import caldav, sync_read
from harness.net import HttpResponse
from harness.sync_model import FAMILY, PERSONAL
from fake_caldav import APP_PASSWORD, APPLE_ID, FAMILY_PATH, FAMILY_URL, FakeICloud, no_network  # noqa: F401
from fake_google_sync import ADDRESS, FakeGoogleSync, client

TZ = "America/New_York"
NY = ZoneInfo(TZ)
START = datetime(2026, 12, 9, tzinfo=NY)
END = datetime(2027, 2, 18, tzinfo=NY)


# -- Personal -----------------------------------------------------------------------------------------

def timed(eid, title, start, end, **more):
    return {"id": eid, "summary": title, "start": {"dateTime": start, "timeZone": TZ},
            "end": {"dateTime": end, "timeZone": TZ}, **more}


def weekly(eid, title, start, end, *lines):
    return timed(eid, title, start, end, recurrence=["RRULE:FREQ=WEEKLY", *lines])


def moved(master, original, start, end, **more):
    return {"id": f"{master}_{original}", "recurringEventId": master, "iCalUID": f"{master}@google.com",
            "originalStartTime": {"dateTime": original, "timeZone": TZ}, "summary": "Standup",
            "start": {"dateTime": start, "timeZone": TZ}, "end": {"dateTime": end, "timeZone": TZ}, **more}


def personal(view, start=START, end=END):
    return sync_read.expand_personal(view, ADDRESS, start, end, TZ)


def calendar():
    g = FakeGoogleSync()
    g.put(timed("dentist1", "Dentist", "2026-12-14T10:00:00-05:00", "2026-12-14T11:00:00-05:00",
                location=" 12 Oak St ", organizer={"email": "Office@Example.com"},
                attendees=[{"email": "Office@Example.com", "responseStatus": "accepted"},
                           {"email": ADDRESS, "self": True, "responseStatus": "tentative"}]))
    g.put(weekly("standup1", "Standup", "2026-12-15T09:00:00-05:00", "2026-12-15T09:30:00-05:00",
                 "EXDATE;TZID=America/New_York:20261222T090000"))
    g.put({"id": "trip1", "summary": "Trip", "start": {"date": "2027-01-04"}, "end": {"date": "2027-01-07"},
           "transparency": "transparent"})
    g.put(timed("invite1", "Planning", "2026-12-16T13:00:00-05:00", "2026-12-16T14:00:00-05:00",
                attendees=[{"email": ADDRESS, "self": True, "responseStatus": "needsAction"}]))
    g.put(timed("gone1", "Old", "2026-12-17T13:00:00-05:00", "2026-12-17T14:00:00-05:00"))
    g.cancel("gone1")
    g.put(timed("hs" + "a" * 32, "Busy (watching kids)", "2026-12-18T09:00:00-05:00",
                "2026-12-18T12:00:00-05:00", extendedProperties={"private": {"harness": "onesync"}}))
    g.put(timed("note1", "Library books due", "2026-12-19T09:00:00-05:00", "2026-12-19T10:00:00-05:00",
                extendedProperties={"private": {"harness": "mail_dates"}}))
    return g


def test_first_read_pages_to_the_end_and_keeps_the_token():
    g = calendar()
    read = sync_read.read_personal(client(g), ADDRESS, {})
    assert read.complete and read.full and not read.rebuilt and not read.unchanged
    assert len(g.queries) == 3 and "syncToken" not in g.queries[0]          # 7 events, 3 a page
    assert g.queries[1]["pageToken"] == "p3" and g.queries[0]["maxResults"] == "2500"
    assert read.cursor == {"token": f"s{g.version}", "ctag": ""}
    assert read.removed == {"gone1"} and "gone1" not in read.upserts
    assert set(read.upserts) == {"dentist1", "standup1", "trip1", "invite1", "hs" + "a" * 32, "note1"}
    assert read.upserts["dentist1"][0] == g.events["dentist1"]["etag"]

    srcs = personal(sync_read.apply({}, read))
    dentist = next(s for s in srcs if s.title == "Dentist")
    assert dentist.uid == "dentist1@google.com" and dentist.inst == "" and dentist.cal == PERSONAL
    assert dentist.start == datetime(2026, 12, 14, 10, tzinfo=NY) and dentist.start.tzinfo == NY
    assert dentist.location == "12 Oak St" and dentist.organizer == "office@example.com"
    assert dentist.partstat == "TENTATIVE" and dentist.calendar_name == ADDRESS and not dentist.ours
    assert dentist.attendees == ("office@example.com", ADDRESS) and dentist.ext_id == "dentist1"
    standups = [s for s in srcs if s.title == "Standup"]
    days = [s.start.date() for s in standups]
    assert date(2026, 12, 15) in days and date(2026, 12, 22) not in days      # its EXDATE
    assert len(standups) == 9 and standups[0].inst == "20261215T140000Z"
    assert all(s.ext_id == "standup1" for s in standups)
    trip = next(s for s in srcs if s.title == "Trip")
    assert trip.all_day and trip.transparent and trip.start == date(2027, 1, 4) and trip.partstat == ""
    assert next(s for s in srcs if s.title == "Planning").partstat == "NEEDS-ACTION"
    # A date from his mail (mail_dates) is his own, not a derived block: a source (sync_read.OURS_MARKS).
    assert {s.title for s in srcs if s.ours} == {"Busy (watching kids)"}
    assert "Old" not in {s.title for s in srcs}


def test_a_delta_moves_one_day_cancels_another_and_changes_an_event():
    g = calendar()
    gc = client(g)
    first = sync_read.read_personal(gc, ADDRESS, {})
    view = sync_read.apply({}, first)
    g.put(moved("standup1", "2026-12-29T09:00:00-05:00", "2026-12-29T15:00:00-05:00",
                "2026-12-29T15:30:00-05:00"))
    g.put(moved("standup1", "2027-01-05T09:00:00-05:00", "2027-01-05T09:00:00-05:00",
                "2027-01-05T09:30:00-05:00", status="cancelled"))
    g.put(timed("dentist1", "Dentist", "2026-12-14T15:00:00-05:00", "2026-12-14T16:00:00-05:00"))
    read = sync_read.read_personal(gc, ADDRESS, first.cursor)
    assert g.queries[-1]["syncToken"] == first.cursor["token"]
    assert read.complete and not read.full and not read.unchanged
    # A cancelled day of a series is an upsert, not a removal: it carries recurringEventId.
    assert set(read.upserts) == {"standup1_2026-12-29T09:00:00-05:00", "standup1_2027-01-05T09:00:00-05:00",
                                 "dentist1"} and read.removed == set()
    srcs = personal(sync_read.apply(view, read))
    by_inst = {s.inst: s for s in srcs if s.uid == "standup1@google.com"}
    assert by_inst["20261229T140000Z"].start == datetime(2026, 12, 29, 15, tzinfo=NY)   # moved, same key
    assert by_inst["20261229T140000Z"].ext_id == "standup1_2026-12-29T09:00:00-05:00"
    assert "20270105T140000Z" not in by_inst and len(by_inst) == 8
    assert sum(1 for s in srcs if s.title == "Standup" and s.start.date() == date(2026, 12, 29)) == 1
    assert next(s for s in srcs if s.title == "Dentist").start == datetime(2026, 12, 14, 15, tzinfo=NY)


def test_a_cancelled_series_is_a_removal_and_takes_its_changed_days():
    g = calendar()
    gc = client(g)
    g.put(moved("standup1", "2026-12-29T09:00:00-05:00", "2026-12-29T15:00:00-05:00",
                "2026-12-29T15:30:00-05:00"))
    first = sync_read.read_personal(gc, ADDRESS, {})
    view = sync_read.apply({}, first)
    g.cancel("standup1")
    read = sync_read.read_personal(gc, ADDRESS, first.cursor)
    assert read.removed == {"standup1"} and read.upserts == {} and "standup1" in read.tombstones
    after = sync_read.apply(view, read)
    assert "standup1" not in after and not any(k.startswith("standup1_") for k in after)
    assert not [s for s in personal(after) if s.title == "Standup"]


def test_a_cancelled_one_off_is_a_removal():
    g = calendar()
    gc = client(g)
    first = sync_read.read_personal(gc, ADDRESS, {})
    g.cancel("dentist1")
    read = sync_read.read_personal(gc, ADDRESS, first.cursor)
    assert read.removed == {"dentist1"}
    assert "Dentist" not in {s.title for s in personal(sync_read.apply(sync_read.apply({}, first), read))}


def test_nothing_new_is_unchanged():
    g = calendar()
    gc = client(g)
    first = sync_read.read_personal(gc, ADDRESS, {})
    read = sync_read.read_personal(gc, ADDRESS, first.cursor)
    assert read.complete and read.unchanged and not read.full and read.upserts == {} and read.removed == set()
    assert len(g.queries) == 4                    # one page, as cheap as it gets


def test_a_token_too_old_reads_everything_again():
    g = calendar()
    gc = client(g)
    first = sync_read.read_personal(gc, ADDRESS, {})
    g.put(timed("new1", "Haircut", "2026-12-21T10:00:00-05:00", "2026-12-21T11:00:00-05:00"))
    g.expire_tokens()
    read = sync_read.read_personal(gc, ADDRESS, first.cursor)
    assert read.complete and read.full and read.rebuilt
    assert "syncToken" in g.queries[3] and "syncToken" not in g.queries[4]
    assert "new1" in read.upserts and "dentist1" in read.upserts and read.cursor["token"] == f"s{g.version}"


def test_full_on_demand_ignores_the_token():
    g = calendar()
    gc = client(g)
    first = sync_read.read_personal(gc, ADDRESS, {})
    read = sync_read.read_personal(gc, ADDRESS, first.cursor, full=True)
    assert read.full and not read.rebuilt and "syncToken" not in g.queries[-1] and len(read.upserts) == 6


def test_a_page_that_fails_makes_the_read_incomplete_and_removes_nothing():
    g = calendar()
    gc = client(g)
    g.answers = [None, 500]
    read = sync_read.read_personal(gc, ADDRESS, {"token": "", "ctag": ""})
    assert not read.complete and read.upserts == {} and read.removed == set()
    assert read.cursor == {"token": "", "ctag": ""} and read.why == "Google couldn't be read"
    first = sync_read.read_personal(gc, ADDRESS, {})
    view = sync_read.apply({}, first)
    g.cancel("dentist1")
    for answer in ("drop", 403, 401):
        g.answers = [answer]
        read = sync_read.read_personal(gc, ADDRESS, first.cursor)
        assert not read.complete and read.removed == set() and read.cursor == first.cursor
        assert sync_read.apply(view, read) == view
        assert sync_read.our_tombstones(read) == set()
    gc._token = None
    gc.key = lambda: ""
    assert sync_read.read_personal(gc, ADDRESS, first.cursor).why == "Google isn't set up"


def test_a_page_with_no_sync_token_at_its_end_is_incomplete():
    g = calendar()
    original = g.request

    def no_token(*a, **kw):
        r = original(*a, **kw)
        body = r.json()
        body.pop("nextSyncToken", None)
        return HttpResponse(r.status, {}, json.dumps(body).encode())
    g.request = no_token
    assert not sync_read.read_personal(client(g), ADDRESS, {}).complete


def test_ours_by_mark_or_id_and_our_tombstones():
    g = FakeGoogleSync()
    hs, hb, cm = "hs" + "0" * 32, "hb" + "1" * 32, "cm" + "2" * 32
    for eid in (hs, hb, cm, "plain1"):
        g.put(timed(eid, eid[:6], "2026-12-14T10:00:00-05:00", "2026-12-14T11:00:00-05:00"))
    g.put(timed("odd1", "Marked", "2026-12-14T12:00:00-05:00", "2026-12-14T13:00:00-05:00",
                extendedProperties={"private": {"harness": "family_gmail"}}))
    gc = client(g)
    first = sync_read.read_personal(gc, ADDRESS, {})
    srcs = personal(sync_read.apply({}, first))
    assert {s.ext_id for s in srcs if s.ours} == {hs, hb, "odd1"}      # his asked-for adds (cm) are his own
    assert {s.ext_id for s in srcs if not s.ours} == {cm, "plain1"}
    for eid in (hs, hb, "plain1"):
        g.cancel(eid)
    g.put({"id": "marked2", "status": "cancelled", "extendedProperties": {"private": {"harness": "onesync"}}})
    read = sync_read.read_personal(gc, ADDRESS, first.cursor)
    assert read.removed == {hs, hb, "plain1", "marked2"}
    assert sync_read.our_tombstones(read) == {hs, "marked2"}


@pytest.mark.parametrize("eid, mark, ours", [
    ("hb" + "1" * 32, "mail_dates", False),               # an appointment from his mail: his, by its mark
    ("hb" + "1" * 32, "family_gmail", True), ("hb" + "1" * 32, None, True), ("hs" + "1" * 32, "onesync", True),
    ("hs" + "1" * 32, "mail_dates", True), ("hs" + "1" * 32, None, True), ("copied1", "onesync", True),
])
def test_what_the_app_made_is_told_by_its_mark_never_taken_for_his(eid, mark, ours):
    def e(uid, **kw):
        kw.update({"extendedProperties": {"private": {"harness": mark}}} if mark else {})
        return timed(uid, "Appt: Dentist", "2026-12-14T10:00:00-05:00", "2026-12-14T11:00:00-05:00",
                     visibility="private", **kw)
    day = moved(eid, "2026-12-15T10:00:00-05:00", "2026-12-15T12:00:00-05:00", "2026-12-15T13:00:00-05:00")
    for events in ([e(eid)], [{**e(eid), "recurrence": ["RRULE:FREQ=DAILY;COUNT=3"]}, day]):       # one, or repeated by hand
        g = FakeGoogleSync()
        for x in events:
            g.put(x)
        srcs = personal(sync_read.apply({}, sync_read.read_personal(client(g), ADDRESS, {})))
        assert srcs and {s.ours for s in srcs} == {ours}
        assert all((s.mail and s.marked and s.kind == "mail_dates") == (mark == "mail_dates") for s in srcs)


def test_a_moved_day_across_the_clock_change_keeps_its_original_key():
    g = FakeGoogleSync()
    g.put(weekly("series1", "Standup", "2026-10-26T09:00:00-04:00", "2026-10-26T09:30:00-04:00",
                 "EXDATE;TZID=America/New_York:20261116T090000"))
    g.put(moved("series1", "2026-11-02T09:00:00-05:00", "2026-11-02T11:00:00-05:00",
                "2026-11-02T11:30:00-05:00"))
    read = sync_read.read_personal(client(g), ADDRESS, {})
    srcs = personal(sync_read.apply({}, read), datetime(2026, 10, 20, tzinfo=NY), datetime(2026, 11, 24, tzinfo=NY))
    got = [(s.inst, s.start) for s in srcs]
    assert got == [("20261026T130000Z", datetime(2026, 10, 26, 9, tzinfo=NY)),
                   ("20261102T140000Z", datetime(2026, 11, 2, 11, tzinfo=NY)),
                   ("20261109T140000Z", datetime(2026, 11, 9, 9, tzinfo=NY)),
                   ("20261123T140000Z", datetime(2026, 11, 23, 9, tzinfo=NY))]


def test_a_day_of_someone_elses_series_stands_alone():
    g = FakeGoogleSync()
    g.put(moved("theirs1", "2026-12-15T09:00:00-05:00", "2026-12-15T10:00:00-05:00",
                "2026-12-15T11:00:00-05:00"))
    srcs = personal(sync_read.apply({}, sync_read.read_personal(client(g), ADDRESS, {})))
    assert [(s.uid, s.inst) for s in srcs] == [("theirs1@google.com", "20261215T140000Z")]


def test_unreadable_series_is_reported_not_guessed():
    g = FakeGoogleSync()
    g.put(timed("odd1", "Odd", "2026-12-15T09:00:00-05:00", "2026-12-15T10:00:00-05:00",
                recurrence=["RRULE:FREQ=WEEKLY;BYSETPOS=1"]))
    g.put({"id": "rdates1", "summary": "Twice", "start": {"date": "2026-12-15"}, "end": {"date": "2026-12-16"},
           "recurrence": ["RDATE;VALUE=DATE:20261220,20270110"]})
    unread = set()
    srcs = sync_read.expand_personal(sync_read.apply({}, sync_read.read_personal(client(g), ADDRESS, {})),
                                     ADDRESS, START, END, TZ, unreadable=unread)
    assert unread == {"odd1"}
    assert [s.start for s in srcs] == [date(2026, 12, 15), date(2026, 12, 20), date(2027, 1, 10)]


def test_types_the_feed_leaves_out_are_left_out():
    g = FakeGoogleSync()
    g.put(timed("wl1", "Home", "2026-12-15T09:00:00-05:00", "2026-12-15T17:00:00-05:00",
                eventType="workingLocation"))
    g.put(timed("ooo1", "Out", "2026-12-16T09:00:00-05:00", "2026-12-16T17:00:00-05:00", eventType="outOfOffice"))
    srcs = personal(sync_read.apply({}, sync_read.read_personal(client(g), ADDRESS, {})))
    assert [s.title for s in srcs] == ["Out"]


# -- Family -------------------------------------------------------------------------------------------

def ics(*events):
    return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\n" + "".join(
        "BEGIN:VEVENT\r\n" + "\r\n".join(e) + "\r\nEND:VEVENT\r\n" for e in events) + "END:VCALENDAR\r\n"


def one(uid, title, start, end, *more):
    return ics([f"UID:{uid}", "DTSTAMP:20261201T000000Z", f"DTSTART;TZID={TZ}:{start}",
                f"DTEND;TZID={TZ}:{end}", f"SUMMARY:{title}", *more])


def family():
    fake = FakeICloud()
    fake.seed(FAMILY_PATH + "swim.ics", one("swim-1", "Swim", "20261214T160000", "20261214T170000",
                                            "LOCATION:Pool", "ORGANIZER:mailto:Parent2@Example.com"))
    fake.seed(FAMILY_PATH + "copy.ics", one("hs-" + "b" * 32, "Dane - Doctor", "20261215T100000",
                                            "20261215T110000"))
    fake.seed(FAMILY_PATH + "added.ics", one("added-2", "Lunch", "20261216T120000", "20261216T130000",
                                             "X-HARNESS-OWNED:1"))
    return fake, caldav.FamilyCalDav(fake, lambda: (APPLE_ID, APP_PASSWORD, FAMILY_URL))


def fam(view, start=START, end=END):
    return sync_read.expand_family(view, start, end, TZ)


def test_family_first_read_lists_everything_and_fetches_it_whole():
    fake, c = family()
    read = sync_read.read_family(c, {})
    assert read.complete and read.full and not read.rebuilt and read.cal == FAMILY
    assert fake.methods() == ["PROPFIND", "PROPFIND", "REPORT", "PROPFIND", "REPORT"]
    assert set(read.upserts) == {FAMILY_PATH + "swim.ics", FAMILY_PATH + "copy.ics", FAMILY_PATH + "added.ics"}
    etag, text = read.upserts[FAMILY_PATH + "swim.ics"]          # XML gives its lines back with \n
    assert (etag, text.replace("\n", "\r\n")) == fake.events[FAMILY_PATH + "swim.ics"]
    assert read.cursor == {"token": fake.sync_token(), "ctag": fake.ctag()}
    srcs = fam(sync_read.apply({}, read))
    swim = next(s for s in srcs if s.title == "Swim")
    assert swim.cal == FAMILY and swim.uid == "swim-1" and swim.inst == "" and swim.location == "Pool"
    assert swim.organizer == "parent2@example.com" and swim.calendar_name == "Family" and not swim.ours
    assert swim.start == datetime(2026, 12, 14, 16, tzinfo=NY) and swim.ext_id == FAMILY_PATH + "swim.ics"
    assert {s.title for s in srcs if s.ours} == {"Dane - Doctor", "Lunch"}


def test_family_ours_is_what_the_app_derived_never_what_he_asked_for():
    """0.28.3: on Family only derived copies (and the App's own test events) are `ours`. An event he asked the
    App to add (calendar_change's "hm-" uid, written by ics_edit.build with no mark) is a source like any other."""
    from harness import ics_edit
    now = datetime(2026, 12, 1, tzinfo=ZoneInfo("UTC"))
    s, e = datetime(2026, 12, 15, 8, 30, tzinfo=NY), datetime(2026, 12, 15, 15, 0, tzinfo=NY)
    asked, series, smoke = ("hm-" + c * 32 for c in "123")
    view = {
        "old-copy": caldav.build_copy_ics("hx-" + "4" * 32, "Sam - Doctor", s, e, now),       # family_copy.py
        "sync-copy": caldav.build_sync_ics("hs-" + "5" * 32, "copy|k", "Sam - Dentist", s, e, now),
        "old-add": caldav.build_ics(caldav.uid_for("p1"), {"title": "Lunch", "start": s.isoformat(),
                                                           "end": e.isoformat()}, now),      # family_add.py
        "bare-copy": one("hs-" + "6" * 32, "Sam - PT", "20261215T100000", "20261215T110000"),   # its mark lost
        "asked": ics_edit.build(asked, "Book fair", s, e, "", "", TZ, now),
        "asked-series": ics_edit.build(series, "School day", s, e, "", "FREQ=WEEKLY;BYDAY=TU,TH,FR", TZ, now),
        "test": ics_edit.build(smoke, "Smoke test: Lunch", s, e, "", "", TZ, now).replace(
            "END:VEVENT", "X-HARNESS-SMOKE:ab12\r\nEND:VEVENT", 1),
        "typed": one("typed-1", "Swim", "20261215T160000", "20261215T170000"),
    }
    srcs = fam(view)
    assert {s.ext_id for s in srcs if s.ours} == {"old-copy", "sync-copy", "old-add", "bare-copy", "test"}
    assert {s.ext_id for s in srcs if not s.ours} == {"asked", "asked-series", "typed"}
    assert [(s.start.month, s.start.day) for s in srcs if s.ext_id == "asked-series"][:4] == [
        (12, 15), (12, 17), (12, 18), (12, 22)]
    assert "X-HARNESS-OWNED" not in view["asked"] and "X-HARNESS-OWNED" in view["old-copy"]


def test_family_unchanged_ctag_reads_nothing_more():
    fake, c = family()
    first = sync_read.read_family(c, {})
    fake.log.clear()
    read = sync_read.read_family(c, first.cursor)
    assert read.complete and read.unchanged and not read.full and read.cursor == first.cursor
    assert fake.methods() == ["PROPFIND"]


def test_family_sync_collection_fetches_changes_and_drops_404s():
    fake, c = family()
    first = sync_read.read_family(c, {})
    view = sync_read.apply({}, first)
    fake.seed(FAMILY_PATH + "swim.ics", one("swim-1", "Swim", "20261214T170000", "20261214T180000"))
    fake.seed(FAMILY_PATH + "new.ics", one("new-1", "Dentist", "20261217T090000", "20261217T100000"))
    fake.remove(FAMILY_PATH + "added.ics")
    fake.log.clear()
    read = sync_read.read_family(c, first.cursor)
    assert read.complete and not read.full and not read.unchanged
    assert set(read.upserts) == {FAMILY_PATH + "swim.ics", FAMILY_PATH + "new.ics"}
    assert read.removed == {FAMILY_PATH + "added.ics"}
    assert read.cursor == {"token": fake.sync_token(), "ctag": fake.ctag()}
    multiget = [b for m, _, _, b in fake.log if m == "REPORT" and b"calendar-multiget" in b]
    assert len(multiget) == 1 and b"added.ics" not in multiget[0] and b"copy.ics" not in multiget[0]
    srcs = fam(sync_read.apply(view, read))
    assert {s.title: s.start.hour for s in srcs} == {"Swim": 17, "Dentist": 9, "Dane - Doctor": 10}


def test_family_cut_short_sync_answer_is_followed_to_the_end():
    fake, c = family()
    first = sync_read.read_family(c, {})
    for n in range(4):
        fake.seed(FAMILY_PATH + f"e{n}.ics", one(f"e-{n}", f"E{n}", "20261218T090000", "20261218T100000"))
    fake.sync_truncate = 2
    read = sync_read.read_family(c, first.cursor)
    assert read.complete and len(read.upserts) == 4
    assert sum(1 for m, _, _, b in fake.log if m == "REPORT" and b"sync-collection" in b) == 2


def test_family_refused_token_reads_everything_again():
    fake, c = family()
    first = sync_read.read_family(c, {})
    fake.seed(FAMILY_PATH + "new.ics", one("new-1", "Dentist", "20261217T090000", "20261217T100000"))
    fake.oldest_token = fake.version
    read = sync_read.read_family(c, first.cursor)
    assert read.complete and read.full and read.rebuilt and len(read.upserts) == 4
    assert read.cursor["token"] == fake.sync_token()


def test_family_full_on_demand_and_without_a_token():
    fake, c = family()
    first = sync_read.read_family(c, {})
    assert sync_read.read_family(c, first.cursor, full=True).full
    assert sync_read.read_family(c, {"token": "", "ctag": first.cursor["ctag"]}).full


def test_family_any_failure_is_incomplete_and_removes_nothing():
    fake, c = family()
    first = sync_read.read_family(c, {})
    view = sync_read.apply({}, first)
    fake.remove(FAMILY_PATH + "added.ics")
    fake.seed(FAMILY_PATH + "new.ics", one("new-1", "Dentist", "20261217T090000", "20261217T100000"))
    for kind, status in (("calendar-multiget", 500), ("sync-collection", 500), ("sync-collection", 403)):
        fake.report_status[kind] = status
        read = sync_read.read_family(c, first.cursor)
        assert not read.complete and read.removed == set() and read.upserts == {}
        assert read.cursor == first.cursor and sync_read.apply(view, read) == view
    fake.report_status["calendar-query"] = 500
    assert not sync_read.read_family(c, {}).complete
    fake.down = True
    assert sync_read.read_family(c, first.cursor).why == "Family couldn't be read"
    fake.down = False
    fake.names[FAMILY_PATH] = "Work"
    assert sync_read.read_family(c, first.cursor).why == "the saved address isn't the Family calendar"


def test_family_multiget_asks_fifty_at_most():
    fake, c = family()
    for n in range(60):
        fake.seed(FAMILY_PATH + f"b{n:02}.ics", one(f"b-{n}", f"B{n}", "20261218T090000", "20261218T100000"))
    read = sync_read.read_family(c, {})
    assert read.complete and len(read.upserts) == 63
    assert sum(1 for m, _, _, b in fake.log if m == "REPORT" and b"calendar-multiget" in b) == 2


def test_family_override_across_the_clock_change_keeps_its_original_key():
    fake = FakeICloud()
    fake.seed(FAMILY_PATH + "series.ics", ics(
        ["UID:series-1", "DTSTAMP:20261001T000000Z", f"DTSTART;TZID={TZ}:20261026T090000",
         f"DTEND;TZID={TZ}:20261026T100000", "RRULE:FREQ=WEEKLY;COUNT=4", "SUMMARY:Piano"],
        ["UID:series-1", "DTSTAMP:20261001T000000Z", f"RECURRENCE-ID;TZID={TZ}:20261102T090000",
         f"DTSTART;TZID={TZ}:20261102T113000", f"DTEND;TZID={TZ}:20261102T123000", "SUMMARY:Piano"],
        ["UID:series-1", "DTSTAMP:20261001T000000Z", f"RECURRENCE-ID;TZID={TZ}:20261109T090000",
         f"DTSTART;TZID={TZ}:20261109T090000", f"DTEND;TZID={TZ}:20261109T100000", "SUMMARY:Piano",
         "STATUS:CANCELLED"]))
    c = caldav.FamilyCalDav(fake, lambda: (APPLE_ID, APP_PASSWORD, FAMILY_URL))
    view = sync_read.apply({}, sync_read.read_family(c, {}))
    srcs = fam(view, datetime(2026, 10, 20, tzinfo=NY), datetime(2026, 11, 30, tzinfo=NY))
    assert [(s.inst, s.start) for s in srcs] == [
        ("20261026T130000Z", datetime(2026, 10, 26, 9, tzinfo=NY)),
        ("20261102T140000Z", datetime(2026, 11, 2, 11, 30, tzinfo=NY)),     # moved, its original key
        ("20261116T140000Z", datetime(2026, 11, 16, 9, tzinfo=NY))]         # the 9th cancelled
    assert {s.key for s in srcs} == {"family|series-1|20261026T130000Z", "family|series-1|20261102T140000Z",
                                     "family|series-1|20261116T140000Z"}


def test_family_resource_that_cant_be_placed_is_reported():
    unread = set()
    view = {FAMILY_PATH + "odd.ics": ics(["UID:odd-1", "DTSTAMP:20261201T000000Z",
                                          f"DTSTART;TZID={TZ}:20261215T090000", "DURATION:PT1H",
                                          "RRULE:FREQ=WEEKLY;BYSETPOS=1", "SUMMARY:Odd"])}
    assert sync_read.expand_family(view, START, END, TZ, unreadable=unread) == []
    assert unread == {FAMILY_PATH + "odd.ics"}

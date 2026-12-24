"""The one sync keeps a block's place, privacy and shown-as as facts of their own, beside its title and times.

They are read from the events, sent, read back and part of what a block says. A block from before they were kept
is as it was: the same hash, so nothing is written again, and what he set on it by hand stays. A block is known
by its mark, never its words, so one that carries an event's name is never taken for the event. Names invented."""
import hashlib
import json
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from types import SimpleNamespace

from harness import caldav, google_cal, ical, meaning, sync_read
from harness import sync_store as ss
from harness.family_copy import plan as copy_plan
from harness.family_gmail import _is_real, _own_drive
from harness.sync_model import ATTEND, DRIVE_BACK, DRIVE_THERE, FAMILY, KIDS, MAYBE, PERSONAL, Plan, Want
from harness.sync_write import (CREATE, UPDATE, Block, Op, _differs, caldav_block, google_block, google_id, reconcile,
                                want_hash)
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from test_calendar_change import NY, ONE, change, r  # noqa: F401
from test_school_runs_bulk_removal import CLEAR, HIS, ask, m  # noqa: F401
from test_sync_read import ADDRESS, END, START, TZ, ics, one, timed
from test_sync_write import NO, c, g, owned_for, want  # noqa: F401
from test_sync_plan import GYM, PT, at as on, fam, run
from test_sync_engine import w  # noqa: F401


# -- read --------------------------------------------------------------------------------------------

def test_private_is_read_from_family_for_an_event_its_series_and_a_changed_day():
    s, e = "20261214T160000", "20261214T170000"
    day = [f"DTSTART;TZID={TZ}:20261216T160000", f"DTEND;TZID={TZ}:20261216T170000"]
    view = {"a": one("a", "A", s, e, "CLASS:PRIVATE"), "b": one("b", "B", s, e, "CLASS:confidential"),
            "c": one("c", "C", s, e, "CLASS:PUBLIC"), "d": one("d", "D", s, e), "e": one("e", "E", s, e, "CLASS:X-HIS"),
            "f": ics(["UID:f", f"DTSTART;TZID={TZ}:{s}", f"DTEND;TZID={TZ}:{e}", "RRULE:FREQ=DAILY;COUNT=3",
                      "SUMMARY:F", "CLASS:PRIVATE"],
                     ["UID:f", f"RECURRENCE-ID;TZID={TZ}:20261215T160000", *day, "SUMMARY:F moved"])}
    got = sync_read.expand_family(view, START, END, TZ)
    assert {x.title: x.private for x in got} == {
        "A": True, "B": True, "C": False, "D": False, "E": True, "F": True, "F moved": True}


def test_private_is_read_from_gmail_and_an_event_from_his_mail_is_private():
    def ev(eid, **more):
        return json.dumps({**timed(eid, eid, "2026-12-14T10:00:00-05:00", "2026-12-14T11:00:00-05:00"),
                           "iCalUID": eid, "etag": '"1"', **more})
    view = {"a": ev("a", visibility="private"), "b": ev("b", visibility="confidential"), "c": ev("c"),
            "d": ev("d", visibility="public"), "e": ev("e", eventType="fromGmail"),
            "f": ev("f", visibility="private", recurrence=["RRULE:FREQ=DAILY;COUNT=2"]),
            "f1": ev("f1", recurringEventId="f", iCalUID="f", originalStartTime={
                "dateTime": "2026-12-15T10:00:00-05:00"})}
    got = sync_read.expand_personal(view, ADDRESS, START, END, TZ)
    assert {x.title: x.private for x in got} == {
        "a": True, "b": True, "c": False, "d": False, "e": True, "f": True, "f1": True}


# -- what a block says ---------------------------------------------------------------------------------

def test_a_block_that_looks_as_before_keeps_its_old_hash():
    def old(w):
        utc = [x.astimezone(timezone.utc).isoformat() for x in (w.start, w.end)]
        return hashlib.sha256(f"{w.title}\n{utc[0]}\n{utc[1]}\n0".encode()).hexdigest()[:32]
    for w in (want(), want(title="Maybe busy (family)", role="maybe")):
        w = replace(w, free=w.role == "maybe")
        assert want_hash(w) == old(w)
        for new in ({"location": "Pool"}, {"private": False}, {"free": not w.free}):
            assert want_hash(replace(w, **new)) != old(w)


def read(g, ext):
    return {ext: google_block(g.fake.events[ext])}


def plan(g, w):
    ext = g.store.owned(w.key).ext_id
    return reconcile(PERSONAL, {w.key: w}, g.store.owned_in(PERSONAL), read(g, ext), NO)


def test_place_privacy_and_shown_as_are_sent_read_back_and_kept_true(g):
    w = want(title="Swim lesson")
    w = replace(w, location="Pool, 5 Main St", private=False, free=True)
    assert g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence).state == ss.READBACK
    ext = google_id(w.key, 0)
    e = g.fake.events[ext]
    assert (e["location"], e["visibility"], e["transparency"]) == ("Pool, 5 Main St", "default", "transparent")
    assert plan(g, w) == []
    # Google leaves out what is at its default.
    del e["visibility"]
    assert plan(g, w) == []
    # Each one changed by hand, or on the event it is for: one change, then nothing.
    for theirs in ({"location": "Elsewhere"}, {"transparency": "opaque"}):
        g.fake.hand_edit(ext, **theirs)
        [op] = plan(g, w)
        assert op.kind == UPDATE and g.w.apply(op, g.fence).state == ss.READBACK
        assert plan(g, w) == []
    g.fake.hand_edit(ext, visibility="private")         # but his private mark is his: it stays
    assert plan(g, w) == []
    for new in ({"location": "Field"}, {"location": ""}, {"private": True}, {"free": False}):
        w = replace(w, **new)
        [op] = plan(g, w)
        assert g.w.apply(op, g.fence).state == ss.READBACK and plan(g, w) == []
    e = g.fake.events[ext]
    assert e["visibility"] == "private" and e["transparency"] == "opaque" and not e["location"]


def test_shown_free_is_the_blocks_own_flag_not_its_words(g):
    maybe = replace(want(title="Swim lesson", role="maybe"), free=True)
    busy = replace(planned()[ATTEND], title="Maybe busy bees picnic")      # the planner's own busy, words aside
    for w, says in ((maybe, "transparent"), (busy, "opaque")):
        assert g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence).state == ss.READBACK
        assert g.fake.events[google_id(w.key, 0)]["transparency"] == says and plan(g, w) == []


def test_an_update_leaves_his_note_colour_and_alert(g):
    w = want()
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    ext = google_id(w.key, 0)
    his = {"description": "bring towels", "colorId": "5", "reminders": {"useDefault": True}}
    g.fake.hand_edit(ext, **his)
    assert plan(g, w) == []
    moved = replace(w, start=w.start + timedelta(hours=1), end=w.end + timedelta(hours=1))
    [op] = plan(g, moved)
    assert g.w.apply(op, g.fence).state == ss.READBACK
    e = g.fake.events[ext]
    assert {k: e[k] for k in his} == his and google_block(e).start == moved.start
    # One he made all day goes back to its times.
    g.fake.hand_edit(ext, start={"date": "2026-10-21"}, end={"date": "2026-10-22"})
    [op] = plan(g, moved)
    assert g.w.apply(op, g.fence).state == ss.READBACK and "date" not in g.fake.events[ext]["start"]


def test_what_he_set_by_hand_on_a_block_from_before_stays(g):
    w = want()
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    g.fake.hand_edit(google_id(w.key, 0), location="Our house", visibility="public", transparency="transparent")
    assert plan(g, w) == []


def test_a_write_left_by_a_crash_on_the_release_before_still_settles(g):
    w = want()
    after = {"title": w.title, "start": w.start.isoformat(), "end": w.end.isoformat(), "all_day": False,
             "role": w.role, "source": w.source, "day": w.day, "hash": want_hash(w)}      # no place, privacy, free
    ext = google_id(w.key, 0)
    jid = g.store.plan(w.key, PERSONAL, CREATE, ext, 0, None, after, g.fence)
    assert g.store.mark_sent(jid, g.fence)
    g.fake.events[ext] = {**g.w._body(ext, w.key, after), "etag": '"9"'}
    [got] = g.w.recover()
    assert got.state == ss.READBACK and plan(g, w) == []


# -- known by its mark, never its words -------------------------------------------------------------------

def block(role, title, start, uid="hs" + "a1" * 16, hours=1):
    end = (datetime.fromisoformat(start) + timedelta(hours=hours)).isoformat()
    return {"id": uid, "etag": '"1"', "summary": title, "status": "confirmed", "start": {"dateTime": start},
            "end": {"dateTime": end}, "extendedProperties": {"private": {
                "harness": "onesync", "sync_key": f"{role}|family|swim-1||"}}}


def test_a_named_block_is_never_his_event_and_never_copied_to_family():
    s = datetime(2026, 11, 23, 9, tzinfo=NY)

    def occ(uid, title):
        return ical.Occurrence(s, s + timedelta(hours=1), False, title, "his@gmail.com", uid=uid)
    ours = "hs" + "a1" * 16 + "@google.com"
    for title in ("Dentist checkup", "Watching kids (Dentist checkup)", "Drive to Dentist checkup",
                  "Stay at the lake house", "School pickup"):
        assert copy_plan([occ(ours, title)], "Sam", TZ) == {} and not _is_real(occ(ours, title)), title
    assert copy_plan([occ("his-own@google.com", "Dentist checkup")], "Sam", TZ)
    assert _is_real(occ("his-own@google.com", "Dentist checkup"))


AT_TEN = "2026-12-01T10:00:00-05:00"
PATH = FAMILY_PATH + "one-off.ics"
UID = "hs" + "a1" * 16


@pytest.mark.parametrize("title", ["Oil change", "Pickup party"])
def test_the_event_is_changed_never_its_block_of_the_same_name(r, title):
    r.icloud.seed(PATH, ONE.replace("Oil change", title))
    r.gmail.events[UID] = block("attend", title, AT_TEN)
    r.tell(change(title=title, dates="2026-12-01"))
    assert PATH not in r.icloud.events and r.gmail.log == []
    assert "still on your" not in r.texts()[-1]


def test_named_on_gmail_he_is_asked_about_the_family_event_not_given_the_block(r):
    r.icloud.seed(PATH, ONE)
    r.gmail.events[UID] = block("attend", "Oil change", AT_TEN)
    r.tell(change(calendar="gmail", title="Oil change", dates="2026-12-01"))
    assert PATH in r.icloud.events and r.gmail.log == []


def test_a_named_block_with_no_event_to_be_found_is_left(r):
    r.gmail.events[UID] = block("attend", "Oil change", AT_TEN)
    r.tell(change(calendar="gmail", title="Oil change", dates="2026-12-01"))
    assert r.gmail.log == [] and "block for a Family event" in r.texts()[-1]


def with_drives(r, title, legs=("drive_there", "drive_back")):
    """Its event's name is on the drive there and the drive back too, as the sync writes them."""
    for n, (role, name, at) in enumerate((("drive_there", "Drive to ", "2026-12-01T09:30:00-05:00"),
                                          ("drive_back", "Drive back from ", "2026-12-01T11:00:00-05:00"))):
        if role in legs:
            uid = "hs" + "bc"[n] * 32
            r.gmail.events[uid] = block(role, name + title, at, uid=uid)


@pytest.mark.parametrize("title, asked", [
    ("Grocery pickup order", "grocery pickup"), ("Run", "run"), ("Fun run club", "fun run"), ("Busy bees", "busy bees"),
    ("Tuxedo drop-off", "tuxedo dropoff"), ("Test drive at the dealer", "test drive"), ("Kids dentist visit", "kids dentist"),
    ("Oil change", "oil")])
def test_part_of_an_events_name_is_the_event_not_its_drives(r, title, asked):
    r.icloud.seed(PATH, ONE.replace("Oil change", title))
    r.gmail.events[UID] = block("attend", title, AT_TEN)
    with_drives(r, title)
    r.tell(change(title=asked, dates="2026-12-01"))
    assert PATH not in r.icloud.events and r.gmail.log == [], r.texts()[-1]


@pytest.mark.parametrize("family", [True, False])
@pytest.mark.parametrize("legs", [("drive_there",), ("drive_there", "drive_back")])
def test_asked_of_gmail_by_the_events_name_its_drive_is_never_taken_for_it(r, legs, family):
    if family:
        r.icloud.seed(PATH, ONE.replace("Oil change", "Grocery pickup order"))
    with_drives(r, "Grocery pickup order", legs)
    r.tell(change(calendar="gmail", title="grocery pickup", dates="2026-12-01"))
    assert r.gmail.log == [] and (PATH in r.icloud.events) == family
    assert ("Grocery pickup order at 10:00 (Family) is. Did you mean that one?" if family else
            "I can't find grocery pickup") in r.texts()[-1]


@pytest.mark.parametrize("asked, off", [("drive there", 0), ("the drive back from grocery pickup", 1)])
def test_a_drive_he_names_as_a_drive_is_that_drive(r, asked, off):
    r.icloud.seed(PATH, ONE.replace("Oil change", "Grocery pickup order"))
    with_drives(r, "Grocery pickup order")
    r.tell(change(calendar="gmail", title=asked, dates="2026-12-01"))
    assert PATH in r.icloud.events
    assert [n for n in (0, 1) if r.gmail.events["hs" + "bc"[n] * 32]["status"] == "cancelled"] == [off]


def test_an_event_he_asks_for_is_not_already_there_because_a_block_has_its_name(r):
    r.gmail.events[UID] = block("attend", "Oil change", AT_TEN)
    c = change(calendar="gmail", op="add", title="Oil change")
    s = datetime.fromisoformat(AT_TEN)
    same, like = r.cc._already_there(c, s, s + timedelta(hours=1))
    assert same is None and like is not None
    r.gmail.events["his1"] = {**block("", "Oil change", AT_TEN, uid="his1"), "extendedProperties": {}}
    assert r.cc._already_there(c, s, s + timedelta(hours=1))[0].series == "his1"


def test_the_syncs_own_school_runs_come_off_by_the_rule(m):
    for n, (role, title, at) in enumerate((("school_drop", "School drop-off", "2026-11-13T08:00:00-05:00"),
                                           ("school_pick", "School pickup", "2026-11-13T15:00:00-05:00"),
                                           ("attend", "School pickup", "2026-11-13T16:00:00-05:00"))):
        uid = "hs" + str(n) * 32
        m.gmail.events[uid] = block(role, title, at, uid=uid)
    m.tells(HIS, ask(CLEAR))                       # Nov 13 is a Friday: its pickup is kept
    m.tap("Approve")
    assert [m.gmail.events["hs" + n * 32]["status"] for n in "012"] == ["cancelled", "confirmed", "confirmed"]


# -- review round 1 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("named", ["School pickup", "Busy (school pickup)"])
def test_a_school_run_comes_off_by_its_mark_never_an_attendance_block_named_like_one(m, named):
    """1. A sync block is a run by its role alone: an attendance block called "School pickup" on a day the
    pickup comes off stays, even by the name the title fallback knows."""
    blocks = (("school_pick", "School pickup", "2026-11-12T15:00:00-05:00"),
              ("attend", named, "2026-11-12T16:00:00-05:00"),
              ("school_pick", "School pickup", "2026-11-13T15:00:00-05:00"))
    for n, (role, title, at) in enumerate(blocks):
        m.gmail.events["hs" + str(n) * 32] = block(role, title, at, uid="hs" + str(n) * 32)
    m.tells(HIS, ask(CLEAR))                       # Nov 12, a Thursday: its pickup comes off
    m.tap("Approve")
    assert [m.gmail.events["hs" + n * 32]["status"] for n in "012"] == ["cancelled", "confirmed", "confirmed"]


def his(title, at, uid="his2", hours=1):
    return {**block("", title, at, uid=uid, hours=hours), "extendedProperties": {}}


@pytest.mark.parametrize("theirs, asked", [("Drive to Dentist appointment", True), ("Drive to Dentist for Sam", False)])
def test_a_drive_named_exactly_is_never_dropped_for_his_event_with_its_words(r, theirs, asked):
    """2. "Drive to Dentist" is weighed against his own event by how well each fits: his "Drive to Dentist
    appointment" fits as well ("appointment" says nothing), so he is asked; one that only contains the words loses."""
    r.icloud.seed(PATH, ONE.replace("Oil change", "Dentist"))
    r.gmail.events[UID] = block("attend", "Dentist", AT_TEN)
    drive = "hs" + "b" * 32
    r.gmail.events[drive] = block("drive_there", "Drive to Dentist", "2026-12-01T09:30:00-05:00", uid=drive)
    r.gmail.events["his2"] = his(theirs, "2026-12-01T08:00:00-05:00")
    r.tell(change(calendar="gmail", title="Drive to Dentist", dates="2026-12-01"))
    assert r.gmail.events["his2"]["status"] == "confirmed" and PATH in r.icloud.events
    assert r.gmail.events[drive]["status"] == ("confirmed" if asked else "cancelled"), r.texts()[-1]
    if asked:
        assert "Drive to Dentist at 9:30" in r.texts()[-1] and theirs in r.texts()[-1]


def test_the_drive_back_he_names_is_taken_not_the_family_event(r):
    """2. Asked of no calendar in particular, the drive back from an event is that drive."""
    r.icloud.seed(PATH, ONE.replace("Oil change", "Grocery pickup order"))
    with_drives(r, "Grocery pickup order")
    r.tell(change(title="the drive back from grocery pickup", dates="2026-12-01"))
    assert PATH in r.icloud.events, r.texts()[-1]
    assert [n for n in (0, 1) if r.gmail.events["hs" + "bc"[n] * 32]["status"] == "cancelled"] == [1], r.texts()


def test_the_drive_rule_counts_drive_only_after_the_legs_own_words(r):
    """6. "Drive to Test drive" names the event's drive only when "drive" is said beyond the event's own word."""
    r.icloud.seed(PATH, ONE.replace("Oil change", "Test drive"))
    r.gmail.events[UID] = block("attend", "Test drive", AT_TEN)
    with_drives(r, "Test drive")
    r.tell(change(title="test drive", dates="2026-12-01"))
    assert PATH not in r.icloud.events and r.gmail.log == [], r.texts()[-1]


@pytest.mark.parametrize("free", [None, False, True])
def test_a_family_want_whose_title_reads_free_is_written_once_and_then_left(c, free):
    """3. A Family block reads back with no shown-as of its own: it says the want's own, set or not, so no rewrite."""
    w = replace(want(cal=FAMILY, title="Maybe busy (family)", role="copy"), free=free)
    assert c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence).state == ss.READBACK
    row = c.store.owned(w.key)
    for _ in range(3):
        raw = c.fake.events[caldav.href_path(row.href)][1]
        actual = {row.ext_id: caldav_block(raw, c.fake.events[caldav.href_path(row.href)][0])}
        assert reconcile(FAMILY, {w.key: w}, c.store.owned_in(FAMILY), actual, NO) == []
        assert actual[row.ext_id].says(row.written_hash)           # and taking it off would know it as ours


def test_a_place_over_several_lines_is_one_place_sent_kept_and_read_back(g):
    """6. A place is normalised the same way for the hash, the journal and the read back."""
    w = replace(want(title="Swim lesson"), location="Pool\n 5 Main St ")
    assert g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence).state == ss.READBACK
    ext = google_id(w.key, 0)
    g.fake.hand_edit(ext, location="Pool\n5   Main St")       # as a calendar may give it back
    assert plan(g, w) == [] and want_hash(w) == want_hash(replace(w, location="Pool 5 Main St"))


def test_private_ignores_an_event_that_isnt_there():
    """6. Neither reader of privacy fails on a missing event."""
    assert ical._private(None) is False
    assert sync_read._private({"visibility": "private"}, None) and not sync_read._private(None)


def test_the_fake_patch_merges_nested_fields_and_a_null_clears_one(g):
    """6. As Google does: a PATCH merges into a nested object, and a null in it clears that field."""
    w = want()
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    ext = google_id(w.key, 0)
    g.fake.hand_edit(ext, extendedProperties={"private": {"harness": "onesync", "sync_key": w.key},
                                              "shared": {"his": "1"}})
    out = g.w.client.change(g.w.address, ext, {"extendedProperties": {"private": {"note": "x", "sync_key": None}}},
                            g.fake.events[ext]["etag"])
    assert out.kind == "ok"
    assert g.fake.events[ext]["extendedProperties"] == {"private": {"harness": "onesync", "note": "x"},
                                                        "shared": {"his": "1"}}


def test_an_old_block_that_looks_as_its_want_is_adopted_and_never_rewritten(monkeypatch):
    """4. The old blocks are found by words and times, the look compared apart: one already as wanted is kept as
    it is, so after a write that was lost and a ledger that was lost there is one block, adopted, not a second."""
    from harness import sync_engine
    w = replace(want(), location="Our house")
    b = Block(w.title, w.start, w.end, False, '"1"', location="Our house")
    other = Block(w.title, w.start, w.end, False, '"1"')
    assert b.words_hash() == other.words_hash() == Block(w.title, w.start, w.end, False).words_hash()
    store = SimpleNamespace(owned=lambda k: None, owned_in=lambda c, live_only=False: {}, source=lambda c: {})
    views = {PERSONAL: {"hb1": "{}", "hb2": "{}"}, FAMILY: {}}
    for blk, ext in ((b, "hb1"), (other, "hb2")):
        e = SimpleNamespace(_views=lambda: views, store=store, client=None, ledger=Rows([ext]), last_sources={})
        monkeypatch.setattr(sync_engine, "google_block", lambda raw, blk=blk: blk)
        adopted, legacy = sync_engine.SyncEngine._adoption(e, Plan({w.key: w}))
        [row] = adopted
        assert legacy == [] and row.ext_id == ext
        assert _differs(row, w, blk) is (blk is other)       # the look is put right once, else nothing


class Rows:
    """The ledger as _adoption reads it: one old Gmail block, live, and nothing of the old Family copier."""

    def __init__(self, ids):
        self.ids = ids
        self.db = self

    def execute(self, sql, *a):
        return [] if "family_copies" in sql else [{"event_id": i} for i in self.ids]

    def now(self):
        return datetime(2026, 10, 21, tzinfo=timezone.utc)


def test_made_here_is_the_old_blocks_only_and_every_reader_of_his_events_leaves_a_sync_block_out():
    """5. made_here keeps its meaning; is_sync stands beside it where "not his event" is asked."""
    sync = "hs" + "a1" * 16
    assert not google_cal.made_here(sync, "Drive to Dentist", False) and google_cal.is_sync(sync)
    assert google_cal.made_here("hb" + "a1" * 16, "Busy (watching kids)")
    s = datetime(2026, 11, 23, 9, tzinfo=NY)
    occ = ical.Occurrence(s, s + timedelta(hours=1), False, "Drive to Dentist", "his@gmail.com",
                          uid=sync + "@google.com")
    assert not _is_real(occ) and not _own_drive(occ)
    assert _own_drive(replace(occ, uid="his-own@google.com"))
    # The old copier's cleanups list and read again only blocks with its own mark and id: never the sync's.
    gc = google_cal.GoogleCalendar(None, lambda: "k", lambda: s)
    assert gc.still_ours(ADDRESS, google_cal.Block(sync, "\"1\"", "Drive to Dentist", s, s)) is False


# -- review round 2 ---------------------------------------------------------------------------------------

def planned() -> dict[str, Want]:
    """The planner's own Personal wants, one of each role it builds here, by role. None of them set by hand."""
    recital = fam("r", "Recital", on(15, 18), on(15, 19), GYM)
    kids = fam("k", "Kids home", on(16, 12), on(16, 13))
    lunch = fam("u", "Lunch thing", on(14, 12), on(14, 13))
    p = run([PT], [recital, kids, lunch], classes={recital.key: "attend", kids.key: "kids"})
    assert all(isinstance(w.free, bool) for w in p.wants.values())          # Family copies too
    return {w.role: w for w in p.wants.values() if w.cal == PERSONAL}


def test_busy_or_free_is_the_planners_never_a_blocks_words(g):
    """1. Every want the planner builds says busy or free itself: free only for a maybe. Named like a maybe, an
    attend, kids or drive block is still written busy, and then left."""
    wants = planned()
    assert {ATTEND, KIDS, MAYBE, DRIVE_THERE, DRIVE_BACK} <= set(wants)
    for role, w in wants.items():
        assert w.free is (role == MAYBE), role
        w = replace(w, title="Maybe busy bees picnic")
        assert g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence).state == ss.READBACK
        says = "transparent" if role == MAYBE else "opaque"
        assert g.fake.events[google_id(w.key, 0)]["transparency"] == says and plan(g, w) == [], role


def test_a_block_read_back_with_no_shown_as_of_its_own_is_not_rewritten():
    """1. A block with no stored shown-as is the want's explicit one, busy or free, whatever its words say."""
    for title in ("Maybe busy (family)", "Dane - Swim"):
        for free in (False, True):
            w = replace(want(cal=FAMILY, title=title, role="copy"), free=free)
            b = Block(w.title, w.start, w.end, w.all_day)
            row = owned_for(w, "x", '"1"', href="x")
            assert b.says(want_hash(w)) and not _differs(row, w, b) and b.look(w.free)[2] is free


def test_not_his_is_one_helper_at_every_reader_of_his_events():
    """2. Each made_here caller that asks "not his event" asks not_his: made here, or a sync block."""
    sync, old = "hs" + "a1" * 16, "hb" + "a1" * 16
    assert google_cal.not_his(sync, "Dentist", False) and google_cal.not_his(old, "Busy (watching kids)")
    assert not google_cal.not_his("his-own", "Dentist", False)
    assert not google_cal.not_his(old, google_cal.APPT + "Dentist", False)      # his appointment from his mail
    s = datetime(2026, 11, 23, 9, tzinfo=NY)
    occs = [ical.Occurrence(s, s + timedelta(hours=1), False, "Dentist", "his@gmail.com", uid=u + "@google.com")
            for u in (sync, old, "his-own")]
    calendar = SimpleNamespace(snapshot=SimpleNamespace(feeds={"g": SimpleNamespace(
        ahead=SimpleNamespace(calendar="his@gmail.com", occurrences=occs))}))
    item = SimpleNamespace(occ=occs[2])
    lines = meaning._ctx_lines(item, calendar, "America/New_York")
    assert lines == ["busy Mon Nov 23, 2026 9:00 AM to 10:00 AM, Gmail"]           # his own alone


def test_the_drive_to_an_event_with_drive_in_its_name_is_that_drive(r):
    """3. "The drive to the test drive" says drive once beyond the event's own name: the drive there is taken."""
    r.icloud.seed(PATH, ONE.replace("Oil change", "Test drive"))
    r.gmail.events[UID] = block("attend", "Test drive", AT_TEN)
    with_drives(r, "Test drive")
    r.tell(change(title="the drive to the test drive", dates="2026-12-01"))
    assert PATH in r.icloud.events and r.gmail.events[UID]["status"] == "confirmed", r.texts()[-1]
    assert [n for n in (0, 1) if r.gmail.events["hs" + "bc"[n] * 32]["status"] == "cancelled"] == [0], r.texts()


def test_a_sync_school_run_he_had_taken_off_stays_off_through_the_engines_own_tick(w, tmp_path):
    """4. The sync makes his school runs; he takes them off by the rule and taps Approve; the engine's next
    ticks, plan and all, read each one cancelled, keep that as his, and write nothing to it."""
    from conftest import Clock
    from harness.ledger import Ledger
    from test_plain_commands import Morning
    from test_sync_asked_for_adds import SCHOOL_UID, asked, judged, wire
    from test_sync_engine import activate, settle, store
    wire(w)
    path = asked(w, SCHOOL_UID, "Maple Room", w.clock() - timedelta(days=9), w.clock() - timedelta(days=9, hours=-6),
                 rule="FREQ=WEEKLY;BYDAY=TU,TH,FR")
    judged(w, path, "transport")
    activate(w)
    runs = {i: dict(e) for i, e in w.g.ours().items()}
    assert len(runs) == 10
    m = Morning(Ledger(str(tmp_path / "morning.sqlite"), clock=Clock()), tmp_path, Clock())
    m.clock.t = w.clock()                          # the same Thursday, Dec 10
    m.gmail.events.update({i: dict(e) for i, e in runs.items()})
    m.tells(HIS, ask({**CLEAR, "dates": "2026-12-10"}))     # after today, all but the Friday pickups
    m.tap("Approve")
    off = [i for i in runs if m.gmail.events[i]["status"] == "cancelled"]
    assert len(off) == 6, m.seen()                 # Dec 11 and 18 drop-offs, both runs on Dec 15 and 17
    for i in off:                                  # what the Approve left on his Gmail, as the sync reads it
        w.g.put(dict(m.gmail.events[i]))
    wrote = len(w.g.writes)
    settle(w, 5)
    assert all(w.g.events[i]["status"] == "cancelled" for i in off)
    assert not [x for x in w.g.writes[wrote:] if x[1] in off], w.g.writes[wrote:]
    assert len(store(w).exceptions()) == 6 and len(w.g.ours()) == 4 and store(w).mode() == ss.ACTIVE

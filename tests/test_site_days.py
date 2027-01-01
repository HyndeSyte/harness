"""His days ahead for his site (site_days.py, 0.29.6): what goes in the message, what never does, and that sending it
can't touch the sync. tests/fixtures/days-ahead.json is the example the site's side checks too (surface/shared/calendar.ts,
daysProblem). All names, places and addresses are invented. No network but a local fake of Cain's link."""
import json
import logging
import pathlib
import re
import threading
import types
from datetime import date, datetime, timedelta, timezone

import pytest

from harness import caldav, calendar_change, google_cal, mail_dates, site_days, sync_engine, sync_write
from harness.cain_relay import CainLink, LinkError
from harness.site_days import UNSHOWN
from harness.sync_model import (ATTEND, COPY, DRIVE_BACK, DRIVE_THERE, FAMILY, KIDS, MAYBE, PERSONAL, SCHOOL_DROP, Src, Want,
                                want_key)
from fake_caldav import FAMILY_PATH
from test_sync_engine import ADDRESS, TOMORROW, activate, at, fam_ics, settle, store, tick, timed, w  # noqa: F401

FIXTURE = pathlib.Path(__file__).parent / "fixtures" / "days-ahead.json"
UTC = timezone.utc
NOW = datetime(2027, 1, 5, 14, 0, 9, 250000, tzinfo=UTC)              # 9:00 AM at home
TZ = "America/New_York"


def canonical(body) -> str:
    """canonical.ts: sorted keys, no spaces, UTF-8."""
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def u(day, hour, minute=0):
    return datetime(2027, 1, day, hour, minute, tzinfo=UTC)


def src(uid, title, start, end, cal=PERSONAL, inst="", **more):
    return Src(cal=cal, uid=uid, inst=inst, start=start, end=end, all_day=not isinstance(start, datetime), title=title,
               ext_id=uid, calendar_name=ADDRESS if cal == PERSONAL else "Family", **more)


def want(role, s, start, end):
    key = want_key(role, s.key, role)
    return key, Want(PERSONAL, key, role, "Busy", start, end, False, s.key)


def build(srcs, wants=(), read=None, now=NOW, mine=lambda s: False, test=lambda k: False, lost=(), **more):
    times = {c: (read or {}).get(c) for c in (PERSONAL, FAMILY)}
    return site_days.build({s.key: s for s in srcs}, dict(wants), lambda nowhere: {c: None if c in nowhere else t for c, t in times.items()},
                           tz=TZ, now=now, mine=mine, test=test, lost=lost, **more)


def example():
    visit = src("v1", "Zebra haircut", u(5, 19, 30), u(5, 20, 15), location="12 Elm Street",
                attendees=(ADDRESS, "sam@example.com"), organizer="sam@example.com")
    school = src("s1", "School", u(6, 13), u(6, 20), cal=FAMILY, inst="20270106T130000Z")
    drop = want(SCHOOL_DROP, school, u(6, 12, 45), u(6, 13, 15))
    return build([
        visit, school,
        src("t1", "Grandma’s visit 🎂", date(2027, 1, 3), date(2027, 1, 7), cal=FAMILY),
        src("c1", "Call\nabout the roof https://meet.example.com/j/123", u(7, 15), u(7, 15, 30),
            location="https://meet.example.com/j/123"),
    ], [want(DRIVE_THERE, visit, u(5, 19, 5), u(5, 19, 30)), want(DRIVE_BACK, visit, u(5, 20, 15), u(5, 20, 45)),
        drop, want(ATTEND, school, u(6, 13), u(6, 20))],
        read={PERSONAL: NOW, FAMILY: NOW - timedelta(minutes=1)},
        alerts=({visit.key: 30, school.key: None, drop[0]: 0}, NOW - timedelta(minutes=2), 30))[0]


def events(body):
    return {e["t"]: e for e in body["events"]}


# -- the shape ---------------------------------------------------------------------------------------------

def test_the_shared_example_byte_for_byte():
    assert canonical(example()) + "\n" == FIXTURE.read_text(encoding="utf-8")


def test_the_example_says_what_it_should():
    body = example()
    assert (body["from"], body["to"], body["made"]) == ("2027-01-05", "2027-02-15", "2027-01-05T14:00:09Z")
    assert body["read"] == {"me": "2027-01-05T14:00:09Z", "family": "2027-01-05T13:59:09Z", "work": None,
                            "alerts": "2027-01-05T13:58:09Z"} and body["work"] == []
    got = events(body)
    visit, school = got["Zebra haircut"], got["School"]
    assert visit["c"] == "me" and visit["p"] == "12 Elm Street" and visit["g"] is True and "r" not in visit
    assert school["c"] == "family" and school["r"] is True and "g" not in school
    assert got["Drive there"]["o"] == got["Drive back"]["o"] == visit["k"] and got["Drive there"]["c"] == "drive"
    assert got["School drop-off"]["o"] == school["k"] and got["School drop-off"]["c"] == "school"
    assert got["Grandma’s visit 🎂"]["s"] == "2027-01-03" and got["Grandma’s visit 🎂"]["e"] == "2027-01-07"
    assert "p" not in got["Call about the roof"] and len(got) == 7
    # His own minutes: 30 before, none, at the start; a drive says none, nor does an event nobody could tell.
    assert visit["a"] == 30 and school["a"] is None and got["School drop-off"]["a"] == 0
    assert not any("a" in got[t] for t in ("Drive there", "Drive back", "Call about the roof", "Grandma’s visit 🎂"))
    text = canonical(body)
    assert not re.search(r"example\.com|sam@|v1|personal\|", text)
    assert [(e["s"], e["k"]) for e in body["events"]] == sorted((e["s"], e["k"]) for e in body["events"])
    assert all(re.fullmatch(r"[A-Za-z0-9_-]{1,64}", e["k"]) for e in body["events"])


def test_titles_are_kept_real_and_only_links_and_addresses_come_out():
    for said, shown in (("Dinner@6.30", "Dinner@6.30"), ("Dr.Lee/Dr.Roe", "Dr.Lee/Dr.Roe"), ("Hotel: Marlow", "Hotel: Marlow"),
                        ("Therapy (private)", "Therapy (private)"), ("Lunch with sam@example.com", "Lunch with"),
                        ("Talk (zoom.example.us/j/9?p=x)", "Talk"), ("www.example.com", "(no title)"),
                        ("Talk Zoom.Example.US/j/9", "Talk"), ("Talk EXAMPLE.COM/x", "Talk"), ("Talk Example.com/x", "Talk"),
                        ("\ufeff", "(no title)"), ("x\ud83d\u2028y", "x y"), ("é" * 300, "é" * 200)):
        assert [e["t"] for e in build([src("a", said, u(6, 15), u(6, 16))])[0]["events"]] == [shown]


def test_declined_cancelled_tests_and_the_past_stay_out_and_a_bad_event_shows_on_its_day():
    body, bad = build([
        src("no", "Declined", u(6, 15), u(6, 16), partstat="DECLINED"), src("off", "Off", u(6, 15), u(6, 16), cancelled=True),
        src("old", "Yesterday", u(4, 15), u(4, 16)), src("late", "Too far", date(2027, 2, 16), date(2027, 2, 17)),
        src("bad", "Bad", u(6, 15), None), src("test", "Test", u(6, 15), u(6, 16)),
        src("ok", "Fine", u(6, 15), u(6, 15)), src("odd", "Same day", date(2027, 1, 6), date(2027, 1, 6)),
        src("room", "Room only", u(6, 15), u(6, 16), attendees=(ADDRESS, "x@resource.calendar.google.com")),
    ], test=lambda k: "|test|" in k)
    got = events(body)
    assert set(got) == {"Fine", "Same day", "Room only", UNSHOWN} and bad == 1
    assert (got[UNSHOWN]["s"], got[UNSHOWN]["e"], got[UNSHOWN]["c"]) == ("2027-01-06", "2027-01-07", "me")
    assert got["Same day"]["e"] == "2027-01-07" and "g" not in got["Room only"]


def test_an_event_with_no_day_makes_its_calendar_not_read_whole():
    read = {PERSONAL: NOW, FAMILY: NOW}
    body, bad = build([src("ok", "Fine", u(6, 15), u(6, 16)), src("x", "No start", None, None)], read=read,
                      lost=[(FAMILY, "past.ics", date(2026, 12, 1)), (FAMILY, "f.ics", date(2027, 1, 8))])
    # A lost one-day event of a day gone by is over: it marks nothing. One with no day (it may still be going on) does.
    assert body["read"]["me"] is None and body["read"]["family"] and bad == 2
    body, bad = build([], read=read, lost=[(FAMILY, "long.ics", None)])
    assert body["read"]["family"] is None and bad == 1
    body, bad = build([src("ok", "Fine", u(6, 15), u(6, 16))], read=read, lost=[(FAMILY, "f.ics", date(2027, 1, 8))])
    assert body["read"]["me"] and body["read"]["family"] and bad == 1
    assert [(e["t"], e["s"], e["c"]) for e in body["events"]] == [("Fine", "2027-01-06T15:00:00Z", "me"), (UNSHOWN, "2027-01-08", "family")]


def test_too_much_drops_the_farthest_days_and_says_where_it_ends():
    many = [src(f"n{d}-{i}", "é" * 100, u(5, 15) + timedelta(days=d, minutes=i), u(5, 16) + timedelta(days=d, minutes=i))
            for d in range(42) for i in range(5)]
    body, _ = build(many)
    assert "2027-01-05" < body["to"] < "2027-02-15"
    assert len(json.dumps(body)) <= site_days.BYTES_MAX and len(canonical(body).encode()) <= site_days.BYTES_MAX
    days = {e["s"][:10] for e in body["events"]}
    assert max(days) == body["to"] and len(body["events"]) == 5 * len(days)
    short = [src(f"m{i}", "x", u(5, 15) + timedelta(hours=i), u(5, 15) + timedelta(hours=i)) for i in range(900)]
    assert len(build(short)[0]["events"]) <= 800


# -- in the real sync --------------------------------------------------------------------------------------

@pytest.fixture
def site(w):
    """The world with the sender on it, sending at once into `sent`; `answer` is raised when it isn't None."""
    w.sent, w.answer = [], None

    def send(body):
        if w.answer is not None:
            raise w.answer
        w.sent.append(json.loads(json.dumps(body)))
    w.e.site = site_days.SiteDays(w.e, send, spawn=lambda job: job())
    return w


def titles(w):
    return sorted(e["t"] for e in w.sent[-1]["events"])


def test_each_thing_once_with_the_sync_on(site, monkeypatch):
    w = site
    monkeypatch.setattr(sync_engine.sync_classes, "classes", lambda ledger, family, raw, tz, name="": {
        s.key: "attend" if s.title == "Recital" else "none" for s in family})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.g.put(timed("same1", "Recital", at(TOMORROW, 18), at(TOMORROW, 19)))
    w.ic.seed(FAMILY_PATH + "rec1.ics", fam_ics("rec1", "Recital", at(TOMORROW, 18), at(TOMORROW, 19)))
    activate(w)
    roles = {r.role for c in (PERSONAL, FAMILY) for r in store(w).owned_in(c, live_only=True).values()}
    assert {COPY, ATTEND} <= roles                                    # the App's own are really there
    # Two events of one title, one on each calendar, are two: nothing goes by a title.
    assert titles(w) == ["Dentist", "Recital", "Recital"]
    assert {e["c"] for e in w.sent[-1]["events"] if e["t"] == "Recital"} == {"me", "family"}
    assert w.sent[-1]["read"]["me"] and w.sent[-1]["read"]["family"]


def test_the_old_copiers_copies_and_an_add_he_asked_for(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.g.put(timed("block1", "Busy", at(TOMORROW, 9), at(TOMORROW, 10)))
    # A copy he made by hand that the old copier follows: no mark of ours, only the ledger's row.
    w.ic.seed(FAMILY_PATH + "hand1.ics", fam_ics("hand1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    asked = caldav.uid_for("made-up")
    w.ic.seed(FAMILY_PATH + asked + ".ics", fam_ics(asked, "Book fair", at(TOMORROW, 11), at(TOMORROW, 12)))
    stray = "hx-" + "7" * 32                                           # the App's mark, and no row and no ask
    w.ic.seed(FAMILY_PATH + stray + ".ics", fam_ics(stray, "Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    now = w.clock().isoformat()

    row = lambda table, **given: _row(w, table, **given)   # noqa: E731
    row("family_copies", key="k1", uid="hand1", href="", hand=1, state="live")
    row("family_gmail", key="g1", event_id="block1", state="live")
    row("family_adds", proposal_id="p1", job_id="j1", uid=asked, state="added")
    tick(w)
    assert titles(w) == ["Book fair", "Dentist"]


def _row(w, table, **given):
    now = w.clock().isoformat()
    cols = [r for r in w.ledger.db.execute(f"PRAGMA table_info({table})")]
    vals = {r["name"]: given.get(r["name"], 0 if "INT" in r["type"] else now) for r in cols if r["notnull"] or r["name"] in given}
    w.ledger.db.execute("PRAGMA foreign_keys=OFF")           # a row alone, without the rows it hangs from
    try:
        with w.ledger.tx() as db:
            db.execute(f"INSERT INTO {table}({','.join(vals)}) VALUES({','.join('?' * len(vals))})", list(vals.values()))
    finally:
        w.ledger.db.execute("PRAGMA foreign_keys=ON")
    assert w.ledger.db.execute("PRAGMA foreign_keys").fetchone()[0] == 1


def asked(n, title, start, end):
    """What calendar_change really sends to Gmail for an add he asked for: its own code makes the body."""
    change, sent = calendar_change.CalendarChange, []
    me = types.SimpleNamespace(tz=TZ, google=types.SimpleNamespace(insert=None), _uid=lambda key, prefix: change._uid(None, key, prefix), _new_times=lambda c: (start, end, ""),
                               _new_words=lambda *a: "", _gmail_address=lambda: ADDRESS, _attempt=lambda entry: None,
                               _bounded=lambda what, fn, address, event: sent.append(event) or types.SimpleNamespace(kind="ok", status=200),
                               _gmail_send=lambda *a: None, _gmail_reread=lambda *a: {})
    me._gmail_side = lambda when: change._gmail_side(me, when)
    change._gmail_add(me, {"title": title, "location": "", "op": "add"}, f"p{n}:0").run()
    return sent[0]


def test_a_blocks_hours_are_those_on_his_calendar_and_work_folds_only_against_what_copies_to_work():
    hers, party = src("h1", "Her class", u(6, 15), u(6, 17), cal=FAMILY), src("p1", "Party", u(7, 18), u(7, 19), cal=FAMILY)
    free = src("f1", "Bins out", u(7, 15), u(7, 16), transparent=True)
    key, wish = want(KIDS, hers, u(6, 15), u(6, 17))                  # the plan now wants two hours
    there = types.SimpleNamespace(start=u(6, 15, 30), end=u(6, 16, 30))  # the block on his calendar still has one
    busy = [[site_days._moment(a), site_days._moment(b)] for a, b in
            ((u(6, 15), u(6, 17)), (u(6, 15, 30), u(6, 16, 30)), (u(7, 15), u(7, 16)), (u(7, 18), u(7, 19)))]
    body = build([hers, party, free], [(key, wish)], held={key: there}, work=(site_days._moment(NOW), busy))[0]
    kids = events(body)["You have the kids"]
    assert (kids["s"], kids["e"]) == ("2027-01-06T15:30:00Z", "2027-01-06T16:30:00Z")
    # Only the stretch on the block's real hours is his copy. One on the plan's wish, on a free event's hours or on a
    # Family event's hours is work's own: none of those is copied to work.
    assert body["work"] == [busy[0], busy[2], busy[3]] and body["read"]["work_same"] == 1


def test_every_kind_of_thing_the_app_writes_is_shown_folded_or_left_out(site, monkeypatch, caplog):
    """Each with the id and the mark the code really gives it. Shown: what is his. Left out: what the App made from
    something else, which is on the page already as that something. Nothing is folded into another line by its title
    or its hours: an event he asked for on both calendars is two events, and both show."""
    w = site
    monkeypatch.setattr(sync_engine.sync_classes, "classes", lambda ledger, family, raw, tz, name="": {
        s.key: "attend" if s.title == "Recital" else "kids" if s.title == "Her class" else "none" for s in family})
    day, hour = TOMORROW, lambda h: (at(TOMORROW, h), at(TOMORROW, h + 1))
    g, fam = w.g.put, lambda uid, title, h: w.ic.seed(FAMILY_PATH + uid + ".ics", fam_ics(uid, title, *hour(h)))
    block = {"extendedProperties": {"private": dict(google_cal.MARK)}}
    # -- on his Gmail calendar
    g(timed("plain1", "His own", *hour(8)))
    due, appt, bare = (mail_dates.note_id(k) for k in ("m1", "m2", "m3"))
    g(google_cal._note_body(due, "Due: Library books", day))                                    # from his mail, all day and free
    _row(w, "mail_dates", key="m1", event_id=due, state="live")
    g(google_cal._note_body(appt, "Appt: Eye exam", day, at(day, 9), busy=True))                # timed and busy; the record lost
    g({k: v for k, v in google_cal._note_body(bare, "Last day: Return a parcel", day).items() if k != "extendedProperties"})
    _row(w, "mail_dates", key="m3", event_id=bare, state="live")                                # the mark not read; the record there
    old, old_lost = google_cal.event_id("f1"), google_cal.event_id("f2")
    g(timed(old, "Busy (old copier)", *hour(10), **block))                                      # the old copier's block
    _row(w, "family_gmail", key="f1", event_id=old, state="live")
    g(timed(old_lost, "Busy (old copier, no record)", *hour(11), **block))
    g(timed(sync_write.google_id("made-up", 1), "Busy (drive there)", *hour(12),               # a block of the sync's, no record
            extendedProperties={"private": {"harness": "onesync"}}))
    ask = lambda n, cal: calendar_change.CalendarChange._uid(None, f"p{n}:0", "hm-" if cal == "family" else "cm")   # noqa: E731
    mine_only = asked(1, "Asked, mine only", *hour(13))
    assert mine_only["id"] == ask(1, "gmail") and "extendedProperties" not in mine_only     # no mark of the App's on it
    g(mine_only)                                    # an add he asked for
    # -- on Family
    fam("fam1", "Family's own", 8)
    fam("rec1", "Recital", 18)                                                                  # one he goes to: the sync blocks his hour
    fam("hand1", "Copied by hand", 9)
    _row(w, "family_copies", key="k1", uid="hand1", href="", hand=1, state="live")              # the old copier follows it
    fam("hx-" + "7" * 32, "Dane - stray copy", 10)                                              # a copy's id and no record
    fam(sync_write.caldav_uid("made-up"), "Dane - the sync's copy", 12)                     # the sync's copy, no record
    added = caldav.uid_for("made-up")
    fam(added, "Added to Family", 11)                                                           # family_add: his ask
    _row(w, "family_adds", proposal_id="pf", job_id="j1", uid=added, state="added")
    fam(ask(2, "family"), "Asked, Family only", 14)
    fam("class1", "Her class", 13)                                                              # he has the kids meanwhile
    # -- the same thing asked for on both calendars: two events, and both lines stay, alike in every field or not
    g(asked(3, "On both", *hour(15))), fam(ask(3, "family"), "On both", 15)
    with caplog.at_level(logging.INFO, logger="harness.site_days"):
        activate(w)
        settle(w, 20)
    # Left out by the App's mark alone, with no record: two on Gmail and two on Family. Counted, never named.
    said = [r.getMessage() for r in caplog.records if "mark alone" in r.getMessage()]
    assert said[-1].startswith("his days ahead: 4 ") and len(said) == len(set(said)) and not re.search("Busy|stray|copy", " ".join(said))
    made = {r.role for cal in (PERSONAL, FAMILY) for r in store(w).owned_in(cal, live_only=True).values()}
    assert {ATTEND, KIDS} <= made                                      # the sync's own blocks are really there
    got = sorted((e["t"], e["c"]) for e in w.sent[-1]["events"])
    assert got == sorted([
        ("His own", "me"), ("Due: Library books", "me"), ("Appt: Eye exam", "me"), ("Last day: Return a parcel", "me"),
        ("Asked, mine only", "me"), ("Family's own", "family"), ("Recital", "family"), ("Added to Family", "family"),
        ("Asked, Family only", "family"), ("Her class", "family"), ("You have the kids", "me"),
        ("On both", "me"), ("On both", "family")])
    # The hours he has the kids are a line of his, with his blocked hours, naming the Family event it is for.
    kids, hers = (next(e for e in w.sent[-1]["events"] if e["t"] == t) for t in ("You have the kids", "Her class"))
    assert kids["o"] == hers["k"] and "p" not in kids and len(kids["s"]) > 10


def test_sent_on_a_change_and_every_fifteen_minutes_and_not_between(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    tick(w, 20, 60)
    del w.sent[:]
    began = w.clock()
    tick(w, 20, 3 * 60)                                                # an hour with no change
    assert 3 <= len(w.sent) <= 5
    made = [datetime.fromisoformat(b["made"].replace("Z", "+00:00")) for b in w.sent]
    assert all(b - a >= timedelta(minutes=15) for a, b in zip(made, made[1:])) and made[0] >= began
    w.g.edit("dentist1", summary="Dentist, moved")
    n = len(w.sent)
    tick(w, 20, 4)
    assert len(w.sent) == n + 1 and titles(w) == ["Dentist, moved"]


def test_it_goes_at_the_start_though_nothing_changed(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    n = len(w.sent)
    old = w.e.site
    w.e = w.make()
    w.e.site = site_days.SiteDays(w.e, old.send, spawn=old.spawn)
    tick(w)                                                            # its first turn, nothing new on either calendar
    assert len(w.sent) == n + 1 and titles(w) == ["Dentist"]


def test_a_calendar_never_read_says_so_and_a_failed_read_keeps_its_time(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.ic.fail_reports = True
    tick(w)
    assert w.e.last_plan is None and titles(w) == ["Dentist"]
    assert w.sent[-1]["read"]["family"] is None and w.sent[-1]["read"]["me"]
    w.ic.fail_reports = False
    w.ic.seed(FAMILY_PATH + "f1.ics", fam_ics("f1", "Picnic", at(TOMORROW, 11), at(TOMORROW, 12)))
    settle(w, 20)
    assert titles(w) == ["Dentist", "Picnic"]
    good = w.sent[-1]["read"]["family"]
    w.ic.fail_reports = True
    w.ic.seed(FAMILY_PATH + "f2.ics", fam_ics("f2", "Unseen", at(TOMORROW, 13), at(TOMORROW, 14)))
    settle(w, 40)
    kept = w.sent[-1]
    assert good <= kept["read"]["family"] < kept["made"] and titles(w) == ["Dentist", "Picnic"]
    # After a restart too, with Family still failing: the time of the last whole read the ledger holds.
    w.e = w.make()
    w.e.site = site_days.SiteDays(w.e, w.sent.append, spawn=lambda job: job())
    tick(w)
    assert w.sent[-1] is not kept and w.sent[-1]["read"]["family"] and titles(w) == ["Dentist", "Picnic"]
    assert w.sent[-1]["read"]["family"] < w.sent[-1]["made"]


def test_an_event_the_sync_cant_read_never_leaves_its_day_looking_free(site):
    w = site
    tick(w)
    bad = fam_ics("odd1", "Secret", at(TOMORROW, 11), at(TOMORROW, 12))
    odd = re.sub(r"DTEND:(\d+)T\d+Z", r"DTEND;VALUE=DATE:\1", bad)   # a start and an end of different kinds
    w.ic.seed(FAMILY_PATH + "odd1.ics", odd)
    settle(w)
    one = w.sent[-1]["events"]
    assert [(e["t"], e["s"], e["c"]) for e in one] == [(UNSHOWN, TOMORROW.isoformat(), "family")]
    settle(w, 20)
    good, n = w.sent[-1]["read"]["family"], len(w.sent)
    # One that repeats has no one day, so it could be today: Family has no time of reading from the moment it came.
    w.ic.seed(FAMILY_PATH + "odd2.ics", odd.replace("odd1", "odd2").replace("SUMMARY", "RRULE:FREQ=WEEKLY\r\nSUMMARY"))
    settle(w, 3)
    assert good and w.sent[-1]["read"]["family"] is None and w.sent[-1]["read"]["me"] and len(w.sent[-1]["events"]) == 1
    # No message between says Family was read at a time from before it came.
    assert [b["read"]["family"] for b in w.sent[n:] if b["read"]["family"] and b["read"]["family"] <= good] == []
    old, w.e = w.e.site, w.make()                                      # and over a restart
    w.e.site = site_days.SiteDays(w.e, old.send, spawn=old.spawn)
    settle(w, 20)
    assert w.sent[-1]["read"]["family"] is None and w.sent[-1]["read"]["me"]
    w.ic.seed(FAMILY_PATH + "odd2.ics", fam_ics("odd2", "Swim", at(TOMORROW, 9), at(TOMORROW, 10)))
    settle(w, 3)
    assert w.sent[-1]["read"]["family"] > good and titles(w) == [UNSHOWN, "Swim"]
    assert not any("Secret" in json.dumps(b) for b in w.sent)


def test_an_event_in_a_time_zone_that_isnt_one_has_no_day_so_family_isnt_read_whole(site):
    w = site
    settle(w, 20)
    good = w.sent[-1]["read"]["family"]
    bad = fam_ics("odd1", "Secret", at(TOMORROW, 11), at(TOMORROW, 12))
    w.ic.seed(FAMILY_PATH + "odd1.ics", re.sub(r"(DTSTART|DTEND):(\d+T\d+)Z", r"\1;TZID=Nowhere/Made-up:\2", bad))
    settle(w, 3)
    assert good and w.sent[-1]["events"] == [] and w.sent[-1]["read"]["family"] is None and w.sent[-1]["read"]["me"]


def test_a_read_that_fails_for_a_while_never_turns_the_time_of_reading_off_or_on(site):
    w = site
    w.ic.seed(FAMILY_PATH + "f1.ics", fam_ics("f1", "Picnic", at(TOMORROW, 11), at(TOMORROW, 12)))
    settle(w, 20)
    n = len(w.sent)
    for minutes in (2, 6, 30):                                         # Family can't be reached, three times over
        w.ic.fail_reports = True
        settle(w, minutes)
        w.ic.fail_reports = False
        settle(w, 6)
    assert len(w.sent) > n + 3 and all(b["read"]["family"] and b["read"]["me"] for b in w.sent[n:])
    odd = re.sub(r"DTEND:(\d+)T\d+Z", r"DTEND;VALUE=DATE:\1", fam_ics("odd2", "Secret", at(TOMORROW, 11), at(TOMORROW, 12)))
    w.ic.seed(FAMILY_PATH + "odd2.ics", odd.replace("SUMMARY", "RRULE:FREQ=WEEKLY\r\nSUMMARY"))
    settle(w, 3)
    n = len(w.sent)
    assert w.sent[-1]["read"]["family"] is None
    for minutes in (2, 6, 30):                                         # and with an event that has no day: never back on
        w.ic.fail_reports = True
        settle(w, minutes)
        w.ic.fail_reports = False
        settle(w, 6)
    assert len(w.sent) > n + 2 and all(b["read"]["family"] is None and b["read"]["me"] for b in w.sent[n:])


def test_a_yearly_event_with_no_month_is_listed_and_its_calendar_read_whole(site):
    w = site
    yearly = fam_ics("y1", "Car papers", at(TOMORROW, 10), at(TOMORROW, 11)).replace(
        "SUMMARY:", f"RRULE:FREQ=YEARLY;BYMONTHDAY={TOMORROW.day}\r\nSUMMARY:")
    w.ic.seed(FAMILY_PATH + "y1.ics", yearly)
    settle(w, 20)
    first = w.sent[-1]["read"]["family"]
    settle(w, 40)
    assert [(e["t"], e.get("r")) for e in w.sent[-1]["events"]] == [("Car papers", True)]
    assert first < w.sent[-1]["read"]["family"]                        # never held at an old time


@pytest.mark.parametrize("cal, raw, day", [
    (PERSONAL, {"start": {"dateTime": "2027-01-06T23:30:00-05:00"}, "end": {"dateTime": "2027-01-07T00:00:00-05:00"}}, date(2027, 1, 6)),
    (PERSONAL, {"start": {"dateTime": "2027-01-06T23:30:00-05:00"}, "end": {"dateTime": "2027-01-07T00:30:00-05:00"}}, None),
    (PERSONAL, {"start": {"date": "2027-01-06"}, "end": {"date": "2027-01-07"}}, date(2027, 1, 6)),
    (PERSONAL, {"start": {"date": "2027-01-06"}, "end": {"date": "2027-01-09"}}, None),          # several days
    (PERSONAL, {"start": {"date": "2027-01-06"}, "end": {"date": "2027-01-07"}, "recurrence": ["RRULE:FREQ=DAILY"]}, None),
    (FAMILY, "DTSTART;TZID=Asia/Tokyo:20270107T090000\r\nDTEND;TZID=Asia/Tokyo:20270107T100000", date(2027, 1, 6)),   # 7 PM at home
    (FAMILY, "DTSTART;TZID=Nowhere/Made-up:20270107T090000\r\nDTEND;TZID=Nowhere/Made-up:20270107T100000", None),
    (FAMILY, "DTSTART:20270107T150000Z\r\nDTEND:20270109T150000Z", None),
    (FAMILY, "DTSTART;VALUE=DATE:20270107\r\nDTEND;VALUE=DATE:20270108", date(2027, 1, 7)),
    (FAMILY, "DTSTART;VALUE=DATE:20270107\r\nDTEND;VALUE=DATE:20270110", None),
    (FAMILY, "DTSTART:20270107T150000Z\r\nDURATION:P3D", None),
    (FAMILY, "DTSTART:20270107T150000Z", date(2027, 1, 7)),
    (FAMILY, "SUMMARY:no start", None),
])
def test_a_lost_event_has_a_day_only_when_it_is_one_day_at_home(cal, raw, day):
    text = json.dumps(raw) if cal == PERSONAL else f"BEGIN:VEVENT\r\n{raw}\r\nEND:VEVENT\r\n"
    assert site_days._day_of(cal, text, site_days.ZoneInfo(TZ)) == day


def test_one_day_with_more_than_fits_is_cut_and_says_so_instead_of_never_going():
    crowd = [src(f"c{i:04}", "Standup", u(5, 15) + timedelta(seconds=i), u(5, 16)) for i in range(900)]
    body, bad = build(crowd)
    assert body["from"] == body["to"] == "2027-01-05" and 400 < len(body["events"]) <= 800
    assert bad == 900 - (len(body["events"]) - 1) and len(json.dumps(body)) <= site_days.BYTES_MAX
    one_more = dict(body, events=body["events"] + [dict(body["events"][-1], k="f" * 24)])
    assert len(json.dumps(one_more)) > site_days.BYTES_MAX              # as many as fit, no fewer
    assert [e["t"] for e in body["events"]].count(UNSHOWN) == 1 and body["events"][0]["t"] == UNSHOWN
    assert [e["s"] + "\n" + e["k"] for e in body["events"]] == sorted(e["s"] + "\n" + e["k"] for e in body["events"])
    wordy = [src(f"w{i:03}", "é" * 200, u(5, 15) + timedelta(seconds=i), u(5, 16), location="é" * 300) for i in range(300)]
    body, bad = build(wordy)
    assert len(json.dumps(body)) <= site_days.BYTES_MAX and 1 < len(body["events"]) < 300
    assert bad == 300 - (len(body["events"]) - 1) and body["events"][0]["t"] == UNSHOWN


def test_others_on_it_never_means_him_under_another_of_his_addresses():
    mine = {"pat@icloud.example"}
    own = src("f1", "Dinner", u(6, 23), u(7, 0), cal=FAMILY, organizer="pat@icloud.example",
              attendees=("pat@icloud.example", ADDRESS.lower()))
    with_her = src("f2", "Recital", u(7, 23), u(8, 0), cal=FAMILY, organizer="pat@icloud.example",
                   attendees=("pat@icloud.example", "sam@icloud.example"))
    got = events(build([own, with_her], me=mine | {ADDRESS.lower()})[0])
    assert "g" not in got["Dinner"] and got["Recital"]["g"] is True
    assert events(build([own])[0])["Dinner"]["g"] is True              # what it said before his addresses were known


def test_a_block_only_planned_is_not_listed_and_one_on_the_calendar_is():
    visit = src("v", "Dentist", u(6, 15), u(6, 16))
    key, block = want(DRIVE_THERE, visit, u(6, 14, 30), u(6, 15))
    assert [e["t"] for e in build([visit], [(key, block)], on=lambda k: False)[0]["events"]] == ["Dentist"]
    assert [e["t"] for e in build([visit], [(key, block)], on={key}.__contains__)[0]["events"]] == ["Drive there", "Dentist"]
    # The hour he has the kids: a line of his with the block's own hours, only when it is there; "maybe" never is.
    hers = src("c1", "Her class", u(6, 14), u(6, 17), cal=FAMILY)
    (kk, kids), (mk, maybe) = want(KIDS, hers, u(6, 14), u(6, 15, 30)), want(MAYBE, hers, u(6, 14), u(6, 15, 30))
    assert [e["t"] for e in build([hers], [(kk, kids), (mk, maybe)], on=lambda k: k == mk)[0]["events"]] == ["Her class"]
    got = events(build([hers], [(kk, kids), (mk, maybe)])[0])
    assert {t: (e["c"], e["s"], e["e"], e.get("o")) for t, e in got.items()} == {
        "Her class": ("family", "2027-01-06T14:00:00Z", "2027-01-06T17:00:00Z", None),
        "You have the kids": ("me", "2027-01-06T14:00:00Z", "2027-01-06T15:30:00Z", got["Her class"]["k"])}


def test_the_days_sent_are_inside_what_the_sync_reads():
    assert sync_engine.AHEAD >= timedelta(days=site_days.DAYS + 1)


def test_a_refusal_that_lasts_reaches_the_health_line_and_clears_when_it_goes(site):
    w = site
    w.answer = LinkError(503, "busy")
    settle(w, 20)
    assert store(w).health(site_days.HEALTH) is None                   # twenty minutes: not yet
    settle(w, 15)
    item = store(w).health(site_days.HEALTH)
    assert item is not None and not item.cleared_at and item.kind == "site" and "site" in item.detail
    w.answer = None
    settle(w, 3)
    after = store(w).health(site_days.HEALTH)
    assert w.sent and (after is None or after.cleared_at)


ICLOUD = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//iPhone OS 18.1//EN
CALSCALE:GREGORIAN
BEGIN:VTIMEZONE
TZID:America/New_York
BEGIN:DAYLIGHT
DTSTART:20070311T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
TZNAME:EDT
TZOFFSETFROM:-0500
TZOFFSETTO:-0400
END:DAYLIGHT
BEGIN:STANDARD
DTSTART:20071104T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
TZNAME:EST
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
CREATED:20261201T120000Z
DTEND;TZID=America/New_York:20270107T200000
DTSTAMP:20261201T120001Z
DTSTART;TZID=America/New_York:20270107T190000
LAST-MODIFIED:20261201T120000Z
SEQUENCE:0
SUMMARY:Made-up recital
UID:0A1B2C3D-0000-4000-8000-MADEUP000001
BEGIN:VALARM
ACTION:DISPLAY
DESCRIPTION:Reminder
TRIGGER:-PT30M
DURATION:PT5M
REPEAT:2
UID:0A1B2C3D-0000-4000-8000-MADEUP000002
X-WR-ALARMUID:0A1B2C3D-0000-4000-8000-MADEUP000002
END:VALARM
END:VEVENT
END:VCALENDAR
""".replace("\n", "\r\n")


def day_of(text):
    return site_days._day_of(FAMILY, text, site_days.ZoneInfo(TZ))


def test_icloud_text_with_its_time_zone_rules_and_an_alarm_still_has_its_one_day():
    """What iCloud really sends: the time zone's own DTSTART and RRULE, and an alarm's DURATION, are not the event's."""
    assert day_of(ICLOUD) == date(2027, 1, 7)
    assert day_of(ICLOUD.replace("SEQUENCE:0", "RRULE:FREQ=WEEKLY\r\nSEQUENCE:0")) is None      # the event's own rule
    assert day_of(ICLOUD.replace("SEQUENCE:0", "DURATION:P3D\r\nSEQUENCE:0").replace("DTEND;TZID=America/New_York:20270107T200000\r\n", "")) is None


@pytest.mark.parametrize("start, day", [
    ("DTSTART;X-MADE-UP=1;TZID=Asia/Tokyo:20270107T090000", date(2027, 1, 6)),       # the zone isn't the first parameter
    ('DTSTART;X-NOTE="a:b;c";TZID=Asia/Tokyo:20270107T090000', date(2027, 1, 6)),
    ('DTSTART;TZID="Asia/Tokyo":20270107T090000', date(2027, 1, 6)),
    ("DTSTART;X-MADE-UP=1;TZID=Nowhere/Made-up:20270107T090000", None),
    ("DTSTART;X-MADE-UP=1;TZID=Asia\r\n /Tokyo:20270107T090000", date(2027, 1, 6)),    # a folded line
])
def test_the_events_time_zone_is_read_wherever_it_stands_on_the_line(start, day):
    text = ICLOUD.replace("DTSTART;TZID=America/New_York:20270107T190000", start).replace(
        "DTEND;TZID=America/New_York:20270107T200000\r\n", "")
    assert day_of(text) == day


def test_an_address_that_cant_be_read_never_stops_the_days_going(site):
    w = site
    w.e.site.me = lambda: 1 / 0
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    settle(w, 3)
    assert titles(w) == ["Dentist"]
    real, w.e.address_fn = w.e.address_fn, lambda: 1 / 0
    try:
        assert site_days.SiteDays._me(w.e.site) == set()
    finally:
        w.e.address_fn = real
    w.e.site.me = lambda: {" MAILTO:Pat@iCloud.Example ", None, ""}
    assert "pat@icloud.example" in site_days.SiteDays._me(w.e.site)


def test_while_nothing_is_meant_to_go_the_health_item_is_shut(site):
    w = site
    w.answer = LinkError(503, "busy")
    settle(w, 35)
    assert store(w).health(site_days.HEALTH) is not None
    w.opt["mode"] = "off"
    settle(w, 3)
    after = store(w).health(site_days.HEALTH)
    assert after is None or after.cleared_at
    settle(w, 40)                                                      # and it doesn't open again while off
    after = store(w).health(site_days.HEALTH)
    assert after is None or after.cleared_at


def test_no_day_is_sent_that_the_sync_didnt_read(site, monkeypatch):
    w = site
    monkeypatch.setattr(sync_engine, "AHEAD", timedelta(days=10))
    settle(w, 20)
    body = w.sent[-1]
    assert (date.fromisoformat(body["to"]) - date.fromisoformat(body["from"])).days == 9


def test_the_blocks_on_the_calendar_and_the_plans_go_by_the_same_keys(site, monkeypatch, caplog):
    w = site
    caplog.set_level(logging.INFO, logger="harness.site_days")
    monkeypatch.setattr(sync_engine.sync_classes, "classes", lambda ledger, family, raw, tz, name="": {
        s.key: "attend" if s.title == "Recital" else "none" for s in family})
    w.ic.seed(FAMILY_PATH + "rec1.ics", fam_ics("rec1", "Recital", at(TOMORROW, 18), at(TOMORROW, 19)))
    activate(w)
    live = {k for c in (PERSONAL, FAMILY) for k in store(w).owned_in(c, live_only=True)}
    assert live and live <= set(w.e.last_plan.wants)
    # One planned and not on the calendar is counted in the log, once.
    visit = src("v", "Dentist", u(6, 15), u(6, 16))
    key, block = want(DRIVE_THERE, visit, u(6, 14, 30), u(6, 15))
    assert site_days.planned_only({key: block}, live) == 1 and site_days.planned_only({key: block}, live | {key}) == 0


def test_a_day_cut_at_the_most_events_holds_exactly_that_many_in_order(monkeypatch):
    monkeypatch.setattr(site_days, "BYTES_MAX", 10 ** 7)
    crowd = [src(f"c{i:04}", "x", u(5, 15) + timedelta(seconds=(i * 7) % 900), u(5, 16)) for i in range(900)]
    body, bad = build(crowd)
    assert len(body["events"]) == site_days.EVENTS_MAX and bad == 101
    order = [e["s"] + "\n" + e["k"] for e in body["events"]]
    assert order == sorted(order) and body["events"][0]["t"] == UNSHOWN
    assert max(e["s"] for e in body["events"]) == "2027-01-05T15:13:18Z"       # the 799 earliest by start, not by name


def test_a_clock_set_back_never_holds_a_send(site):
    w = site
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    n = len(w.sent)
    w.clock.advance(hours=-5)
    tick(w)
    assert len(w.sent) == n + 1 and w.sent[-1]["made"] == w.clock().strftime("%Y-%m-%dT%H:%M:%SZ")
    w.answer = LinkError(0, "x")
    w.clock.advance(minutes=20)
    tick(w)
    w.answer = None
    w.clock.advance(hours=-5)                                          # and after one that failed
    tick(w)
    assert len(w.sent) == n + 2


def test_nothing_goes_while_the_sync_is_off_or_handed_back(site):
    w = site
    w.opt["mode"] = "off"
    settle(w, 20)
    assert w.sent == []
    w.opt["mode"] = "shadow"
    activate(w)
    w.e.roll_back("a made-up reason", w.clock())
    n = len(w.sent)
    settle(w, 40)
    assert len(w.sent) == n


# -- the sending ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("answer", [LinkError(404, "not found"), LinkError(403, "refused"), LinkError(0, "ConnectionRefusedError"),
                                    LinkError(400, "events[0]: t"), RuntimeError("Dentist")])
def test_a_link_that_doesnt_take_it_gives_one_line_and_quiet_and_the_sync_goes_on(site, caplog, answer):
    w = site
    caplog.set_level(logging.DEBUG, logger="harness.site_days")
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.answer = answer
    real, tries = w.e.site.send, []
    w.e.site.send = lambda body: (tries.append(w.clock()), real(body))
    activate(w)                                                        # the sync's own work is done all the same
    assert len(tries) > 3 and all(b - a <= timedelta(minutes=2) for a, b in zip(tries, tries[1:]))
    lines = [r for r in caplog.records if r.name == "harness.site_days"]
    assert len(lines) == 1 and lines[0].levelno == logging.WARNING
    w.answer = None
    settle(w, 2)
    assert titles(w) == ["Dentist"]                                    # and it goes once the link takes it
    assert "Dentist" not in " ".join(r.getMessage() for r in caplog.records if r.name == "harness.site_days")


def test_a_fault_in_putting_it_together_never_reaches_the_sync(site, monkeypatch, caplog):
    w = site
    monkeypatch.setattr(site_days, "build", lambda *a, **k: 1 / 0)
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    assert w.sent == [] and w.errors == []
    assert sum(r.name == "harness.site_days" for r in caplog.records) == 1


def test_the_sync_never_waits_for_a_slow_link_and_only_one_send_runs(w):
    hold, began = threading.Event(), []

    def slow(body):
        began.append(body)
        hold.wait(20)
    w.e.site = site_days.SiteDays(w.e, slow)
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    try:
        activate(w)                                                    # many turns, with the first send still held
        assert len(began) == 1 and w.e.site._going
    finally:
        hold.set()


def test_the_real_line_to_the_link_signs_it_and_an_older_link_refuses_it(monkeypatch):
    from fake_servers import LinkHandler, LinkState
    import http.server
    st, got = LinkState("t" * 40), []
    real = LinkHandler._ok

    def ok(self, text=""):
        got.append((self.command, self.path, text))
        return real(self, text)
    monkeypatch.setattr(LinkHandler, "_ok", ok)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), LinkHandler)
    srv.state = st
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        link = CainLink(lambda: "t" * 40, host="127.0.0.1", port=srv.server_address[1])
        with pytest.raises(LinkError) as e:
            link.calendar(example())
        assert e.value.code == 404 and got[0][:2] == ("POST", "/calendar") and json.loads(got[0][2]) == example()
    finally:
        srv.shutdown()


def test_the_built_app_sends_through_cains_link(tmp_path):
    pytest.importorskip("fcntl")                                       # build() holds a lock Windows doesn't have
    from harness import __main__ as program
    from test_mail_judge_page import _shut
    controller, _, _ = program.build(str(tmp_path), port=0, family_port=0)
    try:
        site = controller.sync.site
        assert isinstance(site, site_days.SiteDays) and site.sync is controller.sync
        assert site.send.__func__ is CainLink.calendar
    finally:
        _shut(controller)

"""What a family member adds to a copy on Family stays when the copy is renewed or moved (ONESYNC.md, "Family copies").
All names, titles and places are invented."""
from datetime import timedelta
from types import SimpleNamespace

import pytest

from harness import caldav, family_copy, sync_engine, sync_plan
from harness.sync_write import caldav_block, merged
from fake_caldav import no_network  # noqa: F401
from test_family_copy import copy as old_copier, occ, on, on_family, read, rig, seed, when  # noqa: F401
from test_sync_engine import (CT, TOMORROW, TZ, activate, at, classify, copies, old_copy, settle, store, tick,  # noqa: F401
                              timed, w as world)
from test_sync_plan import STAY, at as day, mine, run

ADDED = ("LOCATION:The blue door\\, 2nd floor", "DESCRIPTION:Bring the forms\\; ask for Kim " + "x" * 90,
         "URL:https://forms.example/a", "COLOR:teal", "ATTACH;FMTTYPE=image/png;ENCODING=BASE64;VALUE=BINARY:aGk=",
         "CATEGORIES:Teeth", "X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-TITLE=Door:geo:1,2",
         "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Leave now", "DURATION:PT5M", "REPEAT:1", "TRIGGER:-PT30M",
         "END:VALARM")


@pytest.fixture
def w(world, monkeypatch):
    world.opt["name"] = "Sam"
    classify(world, monkeypatch, {})
    world.g.put(timed("a1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    return world


@pytest.fixture
def path(w):
    activate(w)
    [p] = copies(w.ic)
    return p


def add(w, path, *lines):
    text = w.ic.events[path][1]
    w.ic.seed(path, text.replace("END:VEVENT", "\r\n".join(map(caldav._fold, lines)) + "\r\nEND:VEVENT"))


def call(w, path, title):
    old = next(x for x in w.ic.events[path][1].split("\r\n") if x.startswith("SUMMARY"))
    w.ic.human_edit(path, old, "SUMMARY:" + caldav._esc(title))


def move(w, hour, day=TOMORROW):
    w.g.edit("a1", start={"dateTime": at(day, hour).isoformat(), "timeZone": TZ},
             end={"dateTime": at(day, hour + 1).isoformat(), "timeZone": TZ})


def shows(w, path):
    b = caldav_block(w.ic.events[path][1])
    return b.title, b.start.astimezone(CT).hour


def writes(w):
    return [x[:2] for x in w.ic.log if x[0] in ("PUT", "DELETE")]


def holds(w, path, lines=ADDED):
    have = caldav._lines(w.ic.events[path][1])[0]
    return [x for x in lines if x not in have]


# -- one side changed -------------------------------------------------------------------------------------

def test_all_that_was_added_stays_through_a_move_and_a_new_name_and_goes_nowhere_else(w, path, caplog):
    add(w, path, *ADDED)
    settle(w)
    before = len(writes(w))
    move(w, 17)
    settle(w)
    w.g.edit("a1", summary="Doctor")
    settle(w)
    assert shows(w, path) == ("Sam - Doctor", 17) and holds(w, path) == [] and list(copies(w.ic)) == [path]
    assert w.ic.events[path][1].count("LOCATION:") == 1
    assert len(writes(w)) == before + 2             # one write for each change, none after
    assert not any("blue door" in str(e) or "Kim" in str(e) for e in w.g.events.values())
    assert "Kim" not in caplog.text and not any("Kim" in t for t in w.told)


def test_words_typed_in_the_title_are_not_put_back_and_a_blank_title_is(w, path):
    before = len(writes(w))
    call(w, path, "Sam - Dentist, bring forms")
    settle(w, 6)
    assert shows(w, path) == ("Sam - Dentist, bring forms", 15) and len(writes(w)) == before
    call(w, path, "")
    settle(w)
    assert shows(w, path) == ("Sam - Dentist", 15)


def test_a_copy_moved_by_hand_goes_back_with_its_note(w, path):
    add(w, path, *ADDED)
    text = w.ic.events[path][1]
    for name in ("DTSTART", "DTEND"):
        old = next(x for x in text.split("\r\n") if x.startswith(name + ":"))
        text = text.replace(old, old.replace("T2", "T1"))
    w.ic.seed(path, text)
    assert shows(w, path)[1] != 15
    settle(w)
    assert shows(w, path) == ("Sam - Dentist", 15) and holds(w, path) == []


def test_a_private_event_leaves_what_the_family_typed(w, path):
    add(w, path, *ADDED)
    settle(w)
    w.g.edit("a1", visibility="private")
    move(w, 17)
    settle(w)
    assert shows(w, path)[1] == 17 and holds(w, path) == []


# -- both sides changed -----------------------------------------------------------------------------------

@pytest.mark.parametrize("typed, after", [
    ("Sam - Dentist, bring forms", "Sam - Doctor, bring forms"),
    ("Kim takes Sam - Dentist", "Kim takes Sam - Doctor"),
    ("Kim drives Sam to Dentist", "Kim drives Sam to Doctor"),
    ("Teeth day!", "Teeth day!"),
    ("Sam - Doctor", "Sam - Doctor"),
])
def test_both_sides_changed_the_title_and_the_time(w, path, typed, after):
    add(w, path, *ADDED)
    call(w, path, typed)
    w.g.edit("a1", summary="Doctor")
    move(w, 17)
    settle(w)
    assert shows(w, path) == (after, 17) and holds(w, path) == []
    assert {r[0] for r in w.ledger.db.execute("SELECT state FROM sync_journal")} == {"readback"}     # none a failure
    before = len(writes(w))
    settle(w, 6)
    assert len(writes(w)) == before


@pytest.mark.parametrize("ours, wrote, theirs, want", [
    ("Sam - Fir (out Tue 10:30 AM ZZ 1)", "Sam - Fir (out Tue 9:00 AM ZZ 1)", "Sam - Fir with Kim (out Tue 9:00 AM ZZ 1)",
     "Sam - Fir with Kim (out Tue 10:30 AM ZZ 1)"),
    ("Sam - Fir (out Tue)", "Sam - Fir", "Sam - Fir (out Tue), coat", "Sam - Fir (out Tue), coat"),
    ("Sam - Fir", "Sam - Fir (out Tue)", "Sam - Fir (out Tue)", "Sam - Fir"),
    ("Sam - PT", "Sam - Dentist", "Sam - Dentistry", "Sam - Dentistry"),          # whole words only
    ("Sam - PT", "Sam - Dentist", "Dentist, then Dentist", "Dentist, then Dentist"),     # which one? neither
    ("Sam - \\1", "Sam - Dentist", "Sam - Dentist?", "Sam - \\1?"),
    ("Sam - Doctor", "", "Kim - pickup", "Kim - pickup"),               # nothing known of what this wrote
])
def test_the_title_when_both_changed(ours, wrote, theirs, want):
    assert merged(ours, wrote, theirs) == want


LEGS = " (out Tue 9:00 AM ZZ 1)"


@pytest.mark.parametrize("place, typed, after", [
    ("Denver", "Sam - Denver" + LEGS + " pick up 5", "Sam - away" + LEGS + " pick up 5"),
    ("Denver", "Sam - Denver" + LEGS + ", Denver pickup", "Sam - away" + LEGS + ", pickup"),
    ("Denver", "sam - denver", "sam - away"),
    ("Denver", "Sam - Denver, Denver pickup", "Sam - away, pickup"),
    ("Denver", "Sam in DENVER, denver airport pickup 5", "Sam in away, airport pickup 5"),
    ("Denver", "Sam's Denver trip", "Sam's away trip"),
    ("Denver", "Kim drives", "Kim drives"),
    ("Salt Lake City", "salt lake city - Sam", "away - Sam"),
    ("Salt Lake City", "Sam - Salt Lake, Kim drives", "Sam - away" + LEGS),        # part of it: ours alone
    ("Denver", "SamDenver, Kim drives", "Sam - away" + LEGS),                      # inside another word
    ("Fir", "Sam - Fir, Kim drives", "Sam - away, Kim drives"),
    ("Fir", "SamFir, Kim drives", "Sam - away" + LEGS),
    ("La Fir", "Sam - La Fir, glasses", "Sam - away, glasses"),
    ("S\u00e3o Fir", "Sam - Sa\u0303o Fir", "Sam - away" + LEGS),
    ("\u2600", "Sam - \u2600 Kim", "Sam - away" + LEGS),
])
def test_a_place_that_must_hide_leaves_however_it_was_typed(place, typed, after):
    assert merged("Sam - away" + LEGS, f"Sam - {place}{LEGS}", typed) == after


def test_a_hidden_place_leaves_the_copy_on_family(w, path):
    first = TOMORROW + timedelta(days=5)
    w.g.put({"id": "st", "summary": "Stay at the Fir Inn", "start": {"date": first.isoformat()},
             "end": {"date": (first + timedelta(days=3)).isoformat()}})
    w.g.put(timed("fl", "Flight to Denver (ZZ 123)", at(first, 7), at(first, 9)))
    settle(w)
    [p] = [p for p, v in copies(w.ic).items() if "Denver" in v[0]]
    call(w, p, "sam - denver, Denver pickup")
    settle(w)
    w.g.edit("fl", summary="Flight to Password (ZZ 123)")
    settle(w, 6)
    assert caldav_block(w.ic.events[p][1]).title == "sam - away, pickup"


def test_a_word_typed_since_the_last_read_or_during_the_write_is_kept(w, path, monkeypatch):
    monkeypatch.setattr(sync_engine, "FAMILY_EVERY", timedelta(minutes=30))
    settle(w)
    add(w, path, "LOCATION:The blue door")                  # not read by the sync yet
    w.ic.before_write = lambda: add(w, path, "DESCRIPTION:Bring the forms")     # between its read and its write
    move(w, 17)
    settle(w, 40)
    assert shows(w, path) == ("Sam - Dentist", 17)
    assert holds(w, path, ("LOCATION:The blue door", "DESCRIPTION:Bring the forms")) == []


def test_a_lost_answer_adds_no_word_twice(w, path):
    call(w, path, "Sam - Dentist, bring forms")
    settle(w)
    w.ic.drop_response_next = True
    w.g.edit("a1", summary="Doctor")
    settle(w)
    assert shows(w, path)[0] == "Sam - Doctor, bring forms" and list(copies(w.ic)) == [path]


def test_only_the_events_own_lines_are_written_again():
    zone = ["BEGIN:VTIMEZONE", "TZID:Here", "BEGIN:STANDARD", "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY",
            "END:STANDARD", "END:VTIMEZONE"]
    alarm = ["BEGIN:VALARM", "ACTION:EMAIL", "SUMMARY:Go", "DTSTAMP:20260101T000000Z", "STATUS:CANCELLED",
             "END:VALARM"]
    ics = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", *zone, "BEGIN:VEVENT", "UID:u", "DTSTART;TZID=Here:20261211T150000",
                       "DTEND;TZID=Here:20261211T160000", "SUMMARY;LANGUAGE=en:Old", "STATUS:TENTATIVE", *alarm,
                       "END:VEVENT", "END:VCALENDAR"]) + "\r\n"
    now = at(TOMORROW, 9)
    lines = caldav._lines(caldav.edit_sync_ics(ics, "a|b", "New", at(TOMORROW, 17), at(TOMORROW, 18), now))[0]
    text = "\n".join(lines)
    assert "\n".join(zone) in text and "\n".join(alarm) in text and "STATUS:TENTATIVE" in lines
    assert [x for x in lines if x.startswith("SUMMARY")] == ["SUMMARY:New", "SUMMARY:Go"]
    assert caldav_block("\r\n".join(lines)).start == at(TOMORROW, 17)


# -- a copy they made their own ---------------------------------------------------------------------------

@pytest.mark.parametrize("lines", [
    ("RRULE:FREQ=WEEKLY;COUNT=3",), ("ORGANIZER:mailto:kim@example.com", "ATTENDEE:mailto:lee@example.com"),
    ("END:VEVENT", "BEGIN:VEVENT", "UID:{uid}", "RECURRENCE-ID:20261218T210000Z", "DTSTAMP:20261201T000000Z",
     "DTSTART:20261218T220000Z", "DTEND:20261218T230000Z", "SUMMARY:Later"),
])
def test_one_that_repeats_or_has_people_is_never_written_and_he_is_told_once_a_change(w, path, lines):
    uid = path.rsplit("/", 1)[-1][:-4]
    add(w, path, *(x.format(uid=uid) for x in lines))
    was, before, told = w.ic.events[path], len(writes(w)), len(w.told)
    settle(w)
    assert len(w.told) == told                              # it still matches
    move(w, 17)
    settle(w, 10)
    w.g.put(timed("z1", "Lunch", at(TOMORROW, 12), at(TOMORROW, 13)))       # another change: looked at again
    settle(w)
    assert w.ic.events[path] == was and len(writes(w)) == before
    assert len(w.told) == told + 1 and "Changed on your Gmail but not on Family" in w.told[-1]
    assert f"Sam - Dentist on {sync_plan._at(at(TOMORROW, 15), CT)} (moved)" in w.told[-1]
    w.g.edit("a1", summary="Doctor", start=timed("a1", "", at(TOMORROW, 15), at(TOMORROW, 16))["start"],
             end=timed("a1", "", at(TOMORROW, 15), at(TOMORROW, 16))["end"])
    settle(w, 10)
    assert len(w.told) == told + 2 and w.told.pop().count("(renamed)") == 1
    w.g.edit("a1", status="cancelled")
    settle(w, 10)
    assert w.ic.events[path] == was and len(writes(w)) == before and len(w.told) == told + 2
    assert "(cancelled, or moved more than 60 days out)" in w.told[-1]
    assert store(w).mode() == "active" and not store(w).open_health()


def test_six_left_alone_are_one_line_and_it_waits_for_the_morning(w, path):
    days = [TOMORROW + timedelta(days=n + 1) for n in range(6)]
    for n, d in enumerate(days):
        w.g.put(timed(f"m{n}", "Doctor", at(d, 8), at(d, 9)))
    settle(w)
    for p in copies(w.ic):
        add(w, p, "ATTENDEE:mailto:kim@example.com")
    settle(w)
    w.clock.advance(seconds=10 * 3600)                      # 10 PM
    told = len(w.told)
    for n, d in enumerate(days):
        w.g.edit(f"m{n}", start={"dateTime": at(d, 10).isoformat(), "timeZone": TZ},
                 end={"dateTime": at(d, 11).isoformat(), "timeZone": TZ})
    settle(w, 10)
    assert len(w.told) == told
    w.clock.advance(seconds=10 * 3600)
    settle(w, 10)
    assert len(w.told) == told + 1 and w.told[-1].count("(moved)") == 6 and "\n" not in w.told[-1]


def test_one_whose_event_cannot_be_read_is_not_called_cancelled(w, path):
    add(w, path, "RRULE:FREQ=WEEKLY;COUNT=3")
    settle(w)
    told = len(w.told)
    w.g.edit("a1", start={"dateTime": "soon"})
    settle(w, 3)
    assert not any("Changed on your Gmail" in t for t in w.told[told:])


def test_one_made_theirs_since_the_last_read_is_not_written(w, path, monkeypatch):
    [j] = w.ledger.db.execute("SELECT id FROM sync_journal")
    add(w, path, "RRULE:FREQ=WEEKLY;COUNT=3")
    assert w.e._writers()["family"]._read(store(w).journal(j[0]))[0] == "differs"
    monkeypatch.setattr(sync_engine, "FAMILY_EVERY", timedelta(minutes=30))
    was = w.ic.events[path]
    move(w, 17)
    settle(w, 3)
    assert w.ic.events[path] == was


def test_a_copy_that_cannot_be_read_is_not_made_again_over_it(w, path):
    w.ic.human_edit(path, "DTEND:", "DTEND:soon")
    was, before = w.ic.events[path], len(writes(w))
    settle(w, 10)
    assert w.ic.events[path] == was and len(writes(w)) == before


def test_one_written_with_a_length_instead_of_an_end_is_followed(w, path):
    end = next(x for x in w.ic.events[path][1].split("\r\n") if x.startswith("DTEND"))
    w.ic.human_edit(path, end, "DURATION:PT1H")
    move(w, 17)
    settle(w)
    assert shows(w, path) == ("Sam - Dentist", 17) and "DURATION" not in w.ic.events[path][1]


# -- off, back, handed over ----------------------------------------------------------------------------------

OFF = "Taken off Family, with what someone had added to it: "


@pytest.mark.parametrize("change", [
    dict(status="cancelled"), dict(transparency="transparent"), dict(summary="Lunch with Kim"),
    dict(start={"date": TOMORROW.isoformat()}, end={"date": (TOMORROW + timedelta(days=1)).isoformat()}),
    dict(attendees=[{"email": "me@example.com", "self": True, "responseStatus": "declined"}]), None,
])
@pytest.mark.parametrize("what", ["LOCATION:The blue door", "URL:https://forms.example/a", "typed", ""])
def test_he_is_told_once_when_a_copy_with_something_added_comes_off(w, path, change, what):
    if what == "typed":
        call(w, path, "Sam - Dentist, Kim drives")
    elif what:
        add(w, path, what)
    settle(w)
    told = len(w.told)
    move(w, 15, TOMORROW + timedelta(days=90)) if change is None else w.g.edit("a1", **change)
    settle(w, 10)
    assert path not in w.ic.events
    assert w.told[told:] == ([f"{OFF}Sam - Dentist on {sync_plan._at(at(TOMORROW, 15), CT)}."] if what else [])


def test_several_that_came_off_at_night_are_one_line_in_the_morning_also_when_one_is_back(w, path):
    w.g.put(timed("b1", "Doctor", at(TOMORROW, 17), at(TOMORROW, 18)))
    settle(w)
    for p in copies(w.ic):
        add(w, p, *ADDED)
    settle(w)
    w.clock.advance(seconds=10 * 3600)                      # 10 PM
    told = len(w.told)
    w.ic.drop_response_next = True                          # a lost answer is settled later
    for one in ("a1", "b1"):
        w.g.edit(one, status="cancelled")
    settle(w, 10)
    assert copies(w.ic) == {} and len(w.told) == told
    w.g.edit("b1", status="confirmed")
    settle(w, 10)
    assert [v[0] for v in copies(w.ic).values()] == ["Sam - Doctor"]
    w.clock.advance(seconds=10 * 3600)
    settle(w, 10)
    [line] = w.told[told:]
    assert line.startswith(OFF) and "Sam - Dentist on" in line and "; Sam - Doctor on" in line


def test_a_removal_that_did_not_happen_is_not_told(w, path):
    add(w, path, *ADDED)
    settle(w)
    told = len(w.told)
    w.ic.before_write = lambda: add(w, path, "COMMENT:Late word")       # someone writes on it just then
    w.g.edit("a1", status="cancelled")
    while not w.ledger.db.execute("SELECT 1 FROM sync_journal WHERE op='delete'").fetchone():
        tick(w)
    w.g.edit("a1", status="confirmed")
    settle(w, 10)
    assert path in w.ic.events and holds(w, path, ("COMMENT:Late word",)) == []
    for _ in range(9):                                      # over, and left on Family
        tick(w, 8 * 3600)
        settle(w)
    assert path in w.ic.events
    assert not any(OFF in t for t in w.told[told:])


@pytest.mark.parametrize("then", ["over", "handed back"])
def test_a_copy_still_on_family_is_never_said_to_be_off(w, path, monkeypatch, then):
    add(w, path, *ADDED)
    settle(w)
    told = len(w.told)
    monkeypatch.setattr(w.cc, "remove_at", lambda *a: caldav.Outcome("failed", 500))
    w.g.edit("a1", status="cancelled")
    while not w.ledger.db.execute("SELECT 1 FROM sync_journal WHERE op='delete'").fetchone():
        tick(w)
    assert w.ledger.get_meta(sync_engine.FAMILY_OFF) != "{}"
    if then == "over":
        tick(w, 48 * 3600)
    else:
        w.e.roll_back("a test", w.clock())
        w.opt["build"] = "the next one"
        activate(w)
    settle(w, 10)
    assert path in w.ic.events and store(w).mode() == "active"
    assert not any(OFF in t for t in w.told[told:])


def test_a_removal_waits_for_its_answer_and_a_failed_one_is_forgotten(w, path):
    st = store(w)
    jid = st.plan("k", "family", "delete", path, 0, None, None, st.fence())
    w.e._keep_off({"k": ["Sam - Dentist", TOMORROW.isoformat(), jid - 1]})
    w.e._coming_off([], {}, {})
    assert list(w.e._off()) == ["k"]
    st.mark(jid, "failed")
    w.e._coming_off([], {}, {})
    assert w.e._off() == {}


def test_a_copy_that_is_over_stays_when_something_was_added_to_it(w, path):
    w.g.put(timed("b1", "Doctor", at(TOMORROW, 11), at(TOMORROW, 12)))
    w.g.put(timed("c1", "PT", at(TOMORROW, 12), at(TOMORROW, 13)))
    for n, name in enumerate(("Coffee", "Appointment", "Haircut", "Vet")):
        w.g.put(timed(f"d{n}", name, at(TOMORROW, 16 + n), at(TOMORROW, 17 + n)))
    settle(w)
    of = {v[0]: p for p, v in copies(w.ic).items()}
    add(w, of["Sam - Dentist"], *ADDED)
    call(w, of["Sam - Doctor"], "Sam - Doctor: all well")
    add(w, of["Sam - Coffee"], "URL:https://forms.example/a")
    add(w, of["Sam - Appointment"], "ATTACH:https://files.example/photo.jpg")
    add(w, of["Sam - Haircut"], "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT30M", "END:VALARM")
    add(w, of["Sam - Vet"], "RRULE:FREQ=WEEKLY;COUNT=3")
    told = list(w.told)
    for _ in range(9):
        tick(w, 8 * 3600)
        settle(w)
    assert set(copies(w.ic)) == set(of.values()) - {of["Sam - PT"]} and w.told == told


def test_one_marked_cancelled_by_hand_comes_back_with_its_note(w, path):
    add(w, path, "STATUS:CANCELLED", "DESCRIPTION:Bring the forms")
    settle(w)
    assert "STATUS" not in w.ic.events[path][1] and holds(w, path, ("DESCRIPTION:Bring the forms",)) == []


@pytest.mark.parametrize("line, stays", [("DESCRIPTION:Bring the forms", True), ("LOCATION:The blue door", True),
                                         ("URL:https://forms.example/a", True), ("RRULE:FREQ=WEEKLY;COUNT=3", True),
                                         ("DESCRIPTION:", False), ("X-NOTHING:1", False), (
    "BEGIN:VALARM\r\nX-APPLE-DEFAULT-ALARM:TRUE\r\nACTION:AUDIO\r\nTRIGGER:-PT30M\r\nEND:VALARM", False)])
def test_handing_back_leaves_a_copy_with_something_added(w, path, line, stays):
    add(w, path, line)
    settle(w)
    w.e.roll_back("a test", w.clock())
    assert (path in w.ic.events) is stays


def test_switching_over_keeps_an_old_copy_and_what_was_added_to_it(w):
    key = family_copy._key(SimpleNamespace(uid="a1@google.com", instance=""))
    moved = old_copy(w, 1, "Sam - Dentist", at(TOMORROW, 9), at(TOMORROW, 10), key=key)
    call(w, moved, "Sam - Dentist, bring forms")
    add(w, moved, *ADDED)
    noted, bare, called, theirs = (old_copy(w, n, "Sam - Doctor", at(TOMORROW, 8), at(TOMORROW, 9)) for n in (2, 3, 5, 6))
    twin = old_copy(w, 4, "Sam - Dentist", at(TOMORROW, 15), at(TOMORROW, 16))
    add(w, noted, "DESCRIPTION:Bring the forms")
    call(w, called, "Sam - Doctor, Kim drives")
    add(w, theirs, "RRULE:FREQ=WEEKLY;COUNT=3")
    activate(w)
    assert twin not in w.ic.events and {called, theirs} <= set(w.ic.events)
    assert shows(w, moved) == ("Sam - Dentist, bring forms", 15) and holds(w, moved) == [] and copies(w.ic) == {}
    assert noted in w.ic.events and bare not in w.ic.events


def test_the_old_copier_does_not_take_over_his_event_with_a_note(old_copier):
    start = when(old_copier, 5)
    path = seed(old_copier, "Sam - PT", start, extra=("DESCRIPTION:Bring the forms",))
    read(old_copier, occ(uid="u1", start=start))
    read(old_copier, occ(uid="u1", start=when(old_copier, 7)))
    assert "Bring the forms" in on_family(old_copier)[path] and len(on_family(old_copier)) == 1


# -- the rule for hiding: the one in sync_plan ----------------------------------------------------------------

@pytest.mark.parametrize("city, said", [("Fir Harbor", "Fir Harbor"), ("Gate City", "Gate City"), ("Password", "away")])
def test_a_trips_place_goes_through_the_one_rule_for_hiding(city, said):
    flight = mine("fl", f"Flight to {city} (ZZ 123)", day(14, 7), day(14, 9))
    [title] = [x.title for x in run([STAY, flight]).wants.values() if x.role == "trip"]
    assert title.split(" - ", 1)[1].startswith(f"{said} (") and bool(sync_plan._shared(city)) == (said == city)

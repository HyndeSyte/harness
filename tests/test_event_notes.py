"""Notes and a place given with a calendar change are written on the event, read back, and undone with it."""
import json

import pytest

from fake_caldav import no_network  # noqa: F401
from harness import effects, event_text, google_cal, ics_edit, sync_read
from harness.calendar_change import Stopped
from harness.runner import _change_key
from harness.sync_store import ACTIVE, OwnedRow, SyncStore
from test_calendar_context_kept import hand, item, m  # noqa: F401
from test_family_add import on, rig  # noqa: F401
from test_family_copy import GMAIL, seed, when as on_day
from test_family_gmail import g, go, local, school, school_day  # noqa: F401
from test_plain_commands import PT_ID, at

pytestmark = pytest.mark.cain_builds            # as shipped: Cain builds each change and hands it over
TZ = "America/New_York"


def dentist(m, calendar="gmail"):
    if calendar == "gmail":
        return next(e for e in m.gmail.events.values() if e["summary"] == "Dentist" and e["status"] != "cancelled")
    return next(body for _, body in m.icloud.events.values() if "SUMMARY:Dentist" in body)


NOTES = "Bring the card; come early\nPark, rear"


@pytest.mark.parametrize("calendar", ["gmail", "family"])
def test_an_add_reads_back_with_its_note(m, calendar):
    _, out = hand(m, "add the dentist at 3, bring the card",
                  item(calendar, "add", "Dentist", at(15), at(16), notes=NOTES, location="Suite 4"))
    assert out["status"] == "executed" and out["said"].endswith(f", with the note ({calendar.title()})")
    checks = [r[0] for r in m.ledger.db.execute("SELECT settle_json FROM calendar_changes")]
    assert '"holds": {"location": "Suite 4", "notes"' in checks[-1]        # both must read back, not the note alone
    if calendar == "gmail":
        assert dentist(m)["description"] == NOTES
    else:
        assert ics_edit.texts(dentist(m, calendar), "", TZ) == ("Suite 4", NOTES)
    assert m.undo()["status"] == "undone"


@pytest.mark.parametrize("calendar", ["gmail", "family"])
def test_a_note_and_place_alone_go_on_an_event_beside_what_it_holds(m, calendar):
    hand(m, "add the dentist at 3", item(calendar, "add", "Dentist", at(15), at(16), notes="Bring the card"))
    more = item(calendar, "move", "Dentist", at(15), at(16), notes="Ask about the crown", location="Suite 9")
    _, out = hand(m, "note on it: ask about the crown, suite 9", more)
    assert out["status"] == "executed" and "Put the place and the note on Dentist" in out["said"]

    def holds():
        if calendar == "gmail":
            return dentist(m).get("location", ""), dentist(m)["description"]
        return ics_edit.texts(dentist(m, calendar), "", TZ)
    assert holds() == ("Suite 9", "Bring the card\nAsk about the crown")
    _, again = hand(m, "put that note on it", more)       # it's there: not written twice, and said
    assert "already has the place and the note" in again["said"]
    assert holds()[1].count("crown") == 1
    m.undo()
    assert holds() == ("", "Bring the card")


def test_a_note_alone_names_no_calendar_where_nothing_changes(m):
    """The one sync keeps a copy of the event on Family, and his work calendar its busy time: neither has a note."""
    hand(m, "add the dentist at 3", item("gmail", "add", "Dentist", at(15), at(16)))
    m.gmail.events[dentist(m)["id"]].setdefault("iCalUID", f"{dentist(m)['id']}@google.com")
    [src] = [s for s in sync_read.expand_personal({"x": json.dumps(dentist(m))}, GMAIL, at(0), at(23), TZ)]
    store = SyncStore(m.ledger)
    store.set_mode(ACTIVE)
    store.upsert_owned(OwnedRow(f"copy|{src.key}|", "family", "x.ics", "x.ics", '"1"', 0, "copy", "Alex - Dentist", at(15),
                                at(16), False, src.key, "2026-11-11", "live", "", "h"))
    _, out = hand(m, "note on it: bring the card", item("gmail", "move", "Dentist", notes="Bring the card"))
    assert out["said"] == "Done. Put the note on Dentist, 3:00 to 4:00 today (Gmail)"


def test_a_place_on_a_move_is_written_and_said(m):
    _, out = hand(m, "PT moved to 11:30, at the new clinic", item("gmail", "move", "PT", at(11, 30), at(12, 30),
                                                                  location="New clinic"))
    assert ", with the place on Gmail (Gmail" in out["said"] and out["said"].endswith(")")
    assert m.gmail.events[PT_ID]["location"] == "New clinic"


@pytest.mark.parametrize("calendar", ["gmail", "family"])
def test_a_set_over_several_dates_names_its_note_and_its_calendar(m, calendar):
    days = (18, 20, 23)
    _, out = hand(m, "add the dentist at 3 on the 18th, 20th and 23rd, bring the card", *(
        item(calendar, "add", "Dentist", at(15, day=d), at(16, day=d), notes=NOTES) for d in days))
    assert out["said"].endswith(f", with the note, {calendar.title()}") and out["said"].count("Dentist") == 1, out
    _, out = hand(m, "the dentist is at 4 on all three, suite 9", *(
        item(calendar, "move", "Dentist", at(16, day=d), at(17, day=d), dates=f"2026-11-{d}", location="Suite 9",
             notes="Ask about the crown") for d in days))
    assert out["said"].endswith(f", with the place and the note, {calendar.title()}"), out


def test_a_note_for_an_event_already_there_is_said_not_to_be_on_it(m):
    hand(m, "add the dentist at 3", item("gmail", "add", "Dentist", at(15), at(16)))
    _, out = hand(m, "add the dentist at 3, bring the card",
                  item("gmail", "add", "Dentist", at(15), at(16), notes=NOTES))
    assert "The note you gave isn't on it" in out["said"]


def test_notes_are_checked():
    def valid(**more):
        c = item("gmail", more.pop("op", "add"), "Dentist", at(15), at(16), **more)
        return effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [c]})
    assert valid(notes=NOTES)["changes"][0]["notes"] == NOTES
    for bad in ("x" * 1001, "a\rb", "a\u202eb"):
        with pytest.raises(effects.ParamError):
            valid(notes=bad)
    with pytest.raises(effects.ParamError):
        effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [item("gmail", "remove", "PT", notes="x")]})


def test_a_link_in_the_notes_is_refused_in_words(m):
    _, out = hand(m, "add the dentist",
                  item("gmail", "add", "Dentist", at(15), at(16), notes="see https://example.com"))
    assert "the notes have a link" in out["said"]
    assert not any(e["summary"] == "Dentist" for e in m.gmail.events.values())


def test_a_days_note_on_a_family_series_stays_on_that_day():
    body = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:s1", "DTSTART:20261104T200000Z",
                        "DTEND:20261104T210000Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Class", "LOCATION:Hall",
                        "X-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:1,2", "END:VEVENT", "END:VCALENDAR", ""])
    key = "20261111T200000Z"
    moved = ics_edit.move_day(body, key, at(15), at(16), TZ, at(7))
    out = ics_edit.with_texts(moved, key, {"notes": "Bring shoes", "location": "Gym"}, TZ, at(7))
    assert ics_edit.texts(out, key, TZ) == ("Gym", "Bring shoes")
    assert ics_edit.texts(out, "", TZ) == ("Hall", "")
    assert out.count("X-APPLE-STRUCTURED-LOCATION") == 1          # the old pin left with the old place


# -- notes alone never move anything -------------------------------------------------------------
def moved_by_someone(m, calendar, uid, start, end):
    if calendar == "gmail":
        m.gmail.events[uid].update(start={"dateTime": start.isoformat()}, end={"dateTime": end.isoformat()}, etag='"77"')
    else:
        body = ics_edit.move_one(m.icloud.events[uid][1], start, end, TZ, at(7))
        m.icloud.events[uid] = ('"77"', body)


@pytest.mark.parametrize("when", ["before it is read", "before it is written"])
@pytest.mark.parametrize("calendar", ["gmail", "family"])
def test_notes_alone_leave_the_event_where_someone_moved_it(m, monkeypatch, calendar, when):
    hand(m, "add the dentist at 3", item(calendar, "add", "Dentist", at(15), at(16)))
    uid = next(k for k, e in (m.gmail.events if calendar == "gmail" else m.icloud.events).items()
               if "Dentist" in str(e))
    if when == "before it is read":
        moved_by_someone(m, calendar, uid, at(17), at(18))
    else:
        name = "_gmail_fresh" if calendar == "gmail" else "_family_fetch"
        real, late = getattr(m.cc, name), [1]

        def fetch(*a):
            if late:
                late.pop()
                moved_by_someone(m, calendar, uid, at(17), at(18))
            return real(*a)
        monkeypatch.setattr(m.cc, name, fetch)
    note = item(calendar, "move", "Dentist", notes="Bring the card")
    _, out = hand(m, "note on it: bring the card", note)
    if calendar == "gmail":
        assert "T17:00" in dentist(m)["start"]["dateTime"]
        held = dentist(m).get("description", "")
    else:
        assert "T220000Z" in dentist(m, calendar) or "T170000" in dentist(m, calendar)
        held = ics_edit.texts(dentist(m, calendar), "", TZ)[1]
    assert held == "Bring the card" and "5:00 to 6:00 today" in out["said"]


def test_a_note_alone_on_one_day_of_a_series_goes_on_that_day_at_its_time(m):
    hand(m, "class every Wednesday at 3", item("family", "add_series", "Class", at(15), at(16), dates="", days="WE"))
    _, out = hand(m, "note on today's class: bring shoes", item("family", "move", "Class", notes="Bring shoes"))
    body = next(b for _, b in m.icloud.events.values() if "SUMMARY:Class" in b)
    assert out["status"] == "executed" and body.count("BEGIN:VEVENT") == 2
    assert body.count("DESCRIPTION:Bring shoes") == 1 and ics_edit.texts(body, "", TZ)[1] == ""


def test_a_refused_write_is_not_called_done_while_the_note_is_missing(m):
    """Someone moved it to that very time first: the time is as asked, the note isn't on it yet."""
    want = {"kind": "starts", "start": at(12).isoformat(), "end": at(13).isoformat(), "holds": {"notes": "Bring shoes"}}
    with pytest.raises(Stopped) as refused:
        m.cc._fenced("gmail", PT_ID, want, m.gmail.events[PT_ID]["summary"], sent='"0"')
    assert refused.value.kind == "stale"


def test_two_notes_for_one_event_are_two_changes(m):
    pt = item("gmail", "move", "PT", notes="Bring shoes")
    hand(m, "note on PT", pt)
    assert effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [pt]})
    with pytest.raises(effects.ParamError):          # with nothing to put on it, a move needs its times
        effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [item("gmail", "move", "PT")]})
    assert event_text.move_key({**pt, "location": "x", "notes": ""}) != event_text.move_key({**pt, "notes": "x"})
    assert _change_key(pt) != _change_key({**pt, "notes": "Bring the card"})
    event = m.gmail.events[PT_ID]
    assert event["description"] == "Bring shoes" and "T12:00" in event["start"]["dateTime"]


# -- a block of Harness's own ----------------------------------------------------------------------
def drop(m):
    key, uid = m.blocks["drop"]
    return m.gmail.events[uid], m.ledger.db.execute("SELECT state FROM family_gmail WHERE key=?", (key,)).fetchone()[0]


def test_a_note_on_a_school_block_leaves_it_following_school(m):
    _, out = hand(m, "note on the drop-off: bring the form", item("gmail", "move", "drop-off", notes="Bring the form"))
    event, state = drop(m)
    assert out["status"] == "executed" and state == "live" and event["description"] == "Bring the form"
    assert google_cal._plain(event) and google_cal._ours(event)        # its sync still takes it for its own
    assert not google_cal._plain({**event, "description": "Bring the form, and lunch"})     # written on by hand: his
    m.undo()
    event, state = drop(m)
    assert state == "live" and not event["description"] and google_cal._plain(event)


def test_a_place_on_a_school_block_makes_it_his(m):
    hand(m, "drop-off is at the gym", item("gmail", "move", "drop-off", location="Gym"))
    assert drop(m)[1] == "hands_off"


@pytest.mark.parametrize("by", ["him, through Harness", "hand"])
def test_a_block_with_his_note_follows_the_school_day_and_keeps_it(school, by):
    path = school_day(school)
    go(school)
    row = school.ledger.db.execute("SELECT * FROM family_gmail WHERE title LIKE '%drop-off%'").fetchone()
    mark = {} if by == "hand" else {
        "extendedProperties": google_cal.noted(school.google.events[row["event_id"]], "Bring the form")}
    school.google.hand_edit(row["event_id"], description="Bring the form", **mark)
    del school.icloud.events[path]
    seed(school, "School Day", on_day(school, days=3, hour=9, minute=30), hours=6.75)
    go(school)
    go(school)
    at_ = "08:00" if by == "hand" else "09:00"        # one he wrote on by hand is his, as it always was
    assert at_ in [start for title, start, _ in local(school) if "drop-off" in title]
    assert school.google.events[row["event_id"]]["description"] == "Bring the form"


# -- what's there already ----------------------------------------------------------------------------
@pytest.mark.parametrize("have,asked,left", [
    ("Gate code AbC", "Gate code aBc", "Gate code aBc"), ("Bring card", "Bring card\nPark rear", "Park rear"),
    ("Park rear<br>Bring  card", "Bring card\n\nPark rear", None), ("Bring cards", "Bring card", "Bring card")])
def test_only_the_lines_that_are_missing_are_added(have, asked, left):
    assert event_text.missing({"notes": asked}, "", have) == ({"notes": left} if left else {})
    assert event_text.missing({"location": "Suite b"}, "Suite B", "") == {"location": "Suite b"}

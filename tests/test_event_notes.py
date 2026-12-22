"""Notes and a place given with a calendar change are written on the event, read back, and undone with it."""
from datetime import datetime, timedelta

import pytest

from fake_caldav import no_network  # noqa: F401
from harness import effects, event_text, google_cal, ics_edit
from harness.calendar_change import Stopped
from harness.runner import _change_key
from test_calendar_context_kept import hand, item, m  # noqa: F401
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
def test_a_move_puts_a_note_and_place_beside_what_the_event_holds(m, calendar):
    hand(m, "add the dentist at 3", item(calendar, "add", "Dentist", at(15), at(16), notes="Bring the card"))
    more = item(calendar, "move", "Dentist", at(16), at(17), notes="Ask about the crown", location="Suite 9")
    _, out = hand(m, "dentist is at 4 now, suite 9, ask about the crown", more)
    assert out["status"] == "executed" and "with the place and the note" in out["said"]

    def holds():
        if calendar == "gmail":
            return dentist(m).get("location", ""), dentist(m)["description"]
        return ics_edit.texts(dentist(m, calendar), "", TZ)
    assert holds() == ("Suite 9", "Bring the card\nAsk about the crown")
    _, again = hand(m, "dentist at 4, with that note", more)       # it's there: not written twice, and said
    assert "already has the place and the note" in again["said"]
    assert holds()[1].count("crown") == 1
    m.undo()
    assert holds() == ("", "Bring the card")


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


def test_notes_whose_event_stays_at_its_time_are_not_written_and_he_is_told(m):
    _, out = hand(m, "note on PT: bring shoes", item("gmail", "move", "PT", at(12), at(13), notes="Bring shoes"))
    assert "nothing moved" in out["said"] and "The note you gave isn't on it" in out["said"]
    assert not m.gmail.events[PT_ID].get("description")
    with pytest.raises(effects.ParamError):          # a move needs its times
        effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [item("gmail", "move", "PT", notes="x")]})


def test_a_refused_write_is_not_called_done_while_the_note_is_missing(m):
    """Someone moved it to that very time first: the time is as asked, the note isn't on it yet."""
    want = {"kind": "starts", "start": at(12).isoformat(), "end": at(13).isoformat(), "holds": {"notes": "Bring shoes"}}
    with pytest.raises(Stopped) as refused:
        m.cc._fenced("gmail", PT_ID, want, m.gmail.events[PT_ID]["summary"], sent='"0"')
    assert refused.value.kind == "stale"


def test_two_moves_with_different_notes_are_two_changes():
    pt = item("gmail", "move", "PT", at(11, 30), at(12, 30), notes="Bring shoes")
    assert _change_key(pt) != _change_key({**pt, "notes": "Bring the card"})
    assert event_text.move_key({**pt, "location": "x", "notes": ""}) != event_text.move_key({**pt, "notes": "x"})


# -- a block of Harness's own ----------------------------------------------------------------------
def drop(m):
    key, uid = m.blocks["drop"]
    return m.gmail.events[uid], m.ledger.db.execute("SELECT state FROM family_gmail WHERE key=?", (key,)).fetchone()[0]


def when_of(event):
    return [datetime.fromisoformat(event[k]["dateTime"]) for k in ("start", "end")]


def test_a_note_alone_on_a_school_block_is_not_written_and_he_is_told(m):
    """Its sync would take the block for his, or write over the note: so none is put there."""
    start, end = when_of(drop(m)[0])
    _, out = hand(m, "note on the drop-off: bring the form",
                  item("gmail", "move", "drop-off", start, end, notes="Bring the form"))
    event, state = drop(m)
    assert "The note you gave isn't on it" in out["said"]
    assert state == "live" and not event.get("description") and when_of(event) == [start, end]


def test_a_school_block_moved_with_a_note_is_his_so_its_sync_leaves_both(m):
    start, end = (x + timedelta(minutes=10) for x in when_of(drop(m)[0]))
    _, out = hand(m, "drop-off is ten minutes later, bring the form",
                  item("gmail", "move", "drop-off", start, end, notes="Bring the form"))
    event, state = drop(m)
    assert out["status"] == "executed" and state == "hands_off"
    assert event["description"] == "Bring the form" and when_of(event) == [start, end]
    assert not google_cal._plain(event)              # and its sync's own read says so too


# -- what's there already ----------------------------------------------------------------------------
@pytest.mark.parametrize("have,asked,left", [
    ("Gate code AbC", "Gate code aBc", "Gate code aBc"), ("Bring card", "Bring card\nPark rear", "Park rear"),
    ("Park rear<br>Bring  card", "Bring card\n\nPark rear", None), ("Bring cards", "Bring card", "Bring card")])
def test_only_the_lines_that_are_missing_are_added(have, asked, left):
    assert event_text.missing({"notes": asked}, "", have) == ({"notes": left} if left else {})
    assert event_text.missing({"location": "Suite b"}, "Suite B", "") == {"location": "Suite b"}

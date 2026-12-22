"""Notes and a place given with a calendar change are written on the event, read back, and undone with it."""
import pytest

from fake_caldav import no_network  # noqa: F401
from harness import effects, ics_edit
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
                  item(calendar, "add", "Dentist", at(15), at(16), notes=NOTES))
    assert out["status"] == "executed" and out["said"].endswith("with the note")
    if calendar == "gmail":
        assert dentist(m)["description"] == NOTES
    else:
        assert ics_edit.texts(dentist(m, calendar), "", TZ) == ("", NOTES)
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


def test_a_place_on_a_move_is_written_and_said(m):
    _, out = hand(m, "PT moved to 11:30, at the new clinic", item("gmail", "move", "PT", at(11, 30), at(12, 30),
                                                                  location="New clinic"))
    assert out["said"].endswith("with the place on Gmail")
    assert m.gmail.events[PT_ID]["location"] == "New clinic"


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
    out = ics_edit.with_texts(moved, key, {"notes": "Bring shoes", "location": "Gym"}, TZ)
    assert ics_edit.texts(out, key, TZ) == ("Gym", "Bring shoes")
    assert ics_edit.texts(out, "", TZ) == ("Hall", "")
    assert out.count("X-APPLE-STRUCTURED-LOCATION") == 1          # the old pin left with the old place

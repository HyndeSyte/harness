"""Notes given with a calendar change are written on the event, read back, and undone with it."""
import pytest

from fake_caldav import no_network  # noqa: F401
from harness import effects, ics_edit
from test_calendar_context_kept import hand, item, m  # noqa: F401
from test_plain_commands import at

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

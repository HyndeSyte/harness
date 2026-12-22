"""One request takes an event off and adds one of the same name at the same time.

The add was judged "already there" against the very event about to come off, and then that came off: he had neither.
Now the new one goes on first and the old one comes off only then. All names are invented.
"""
import pytest

from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from harness import caldav
from test_second_correction import (Morning, TZ, add, at, change, family, gmail, hand, m, move, off,  # noqa: F401
                                    plain_prompt, put, written)

pytestmark = pytest.mark.cain_builds
BOTH = pytest.mark.parametrize("cal", ["gmail", "family"])
ROOM = "12 Example Rd"


def on(m, cal, title="Dentist"):
    """Each one of that name on that calendar: where it is, or "" for none given."""
    if cal == "gmail":
        return [e.get("location", "") for e in m.gmail.events.values()
                if e.get("summary") == title and e.get("status") != "cancelled"]
    return [next((x[9:] for x in ics.split("\r\n") if x.startswith("LOCATION:")), "") for ics in family(m, title)]


def ics(m, uid, title, day, start, end, *extra):
    m.icloud.seed(f"{FAMILY_PATH}{uid}.ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", f"UID:{uid}", "DTSTAMP:20261101T120000Z",
        f"DTSTART;TZID={TZ}:202611{day:02}T{start}0000", f"DTEND;TZID={TZ}:202611{day:02}T{end}0000",
        f"SUMMARY:{title}", *extra, "END:VEVENT", "END:VCALENDAR", ""]))


def seed(m, cal, extra=""):
    """The old one, as he made it himself: 2 to 3 today."""
    if cal == "gmail":
        put(m, "old", "Dentist", 14, 15)
        m.gmail.events["old"].update({"description": extra} if extra else {})
        return
    ics(m, "old", "Dentist", 11, 14, 15, *([f"DESCRIPTION:{extra}"] if extra else []), "BEGIN:VALARM", "ACTION:NONE",
        "TRIGGER;VALUE=DATE-TIME:19760401T005545Z", "X-APPLE-DEFAULT-ALARM:TRUE", "END:VALARM")


def new(cal, **kw):
    return {**add("Dentist", 14, 15, cal=cal), "location": ROOM, **kw}


def ask(m, *changes, words="the dentist at 2 is wrong, put it in again"):
    return hand(m, m.he_says(words), *changes)


def weekly(m, cal):
    """Swim, Wednesdays 5 to 6, since last week."""
    if cal == "family":
        return ics(m, "swim", "Swim", 4, 17, 18, "RRULE:FREQ=WEEKLY")
    put(m, "swim", "Swim", 17, 18, day=4)
    m.gmail.events["swim"]["recurrence"] = ["RRULE:FREQ=WEEKLY"]
    for day in (11, 18):
        m.gmail.look("", f"swim_202611{day}T220000Z")
    change_ = m.gmail.change

    def ends(address, uid, fields, etag):                    # as Google does: an ended series has no later days
        got = change_(address, uid, fields, etag)
        if "UNTIL" in str(fields.get("recurrence")):
            for day in (11, 18):
                m.gmail.events[f"swim_202611{day}T220000Z"]["status"] = "cancelled"
        return got
    m.gmail.change = ends


def times(m, cal, title="Swim"):
    """The starts of that name from today on for two weeks."""
    return sorted(f.start.astimezone(at(1).tzinfo).strftime("%d %H") for f in m.cc._read(
        cal, [at(1).date(), at(1, day=25).date()])[0] if f.title == title)


@BOTH
@pytest.mark.parametrize("order", [1, -1])
def test_the_old_one_goes_and_the_new_one_is_there(m, cal, order):
    seed(m, cal)
    out = ask(m, *[off("Dentist", cal=cal), new(cal)][::order])
    assert out["status"] == "executed" and on(m, cal) == [ROOM], out
    assert "Added Dentist" in out["said"] and "Took off" in out["said"], out
    assert "still" not in out["said"] and "lready" not in out["said"], out


@BOTH
def test_the_same_event_in_every_way_is_left_and_that_is_said(m, cal):
    seed(m, cal)
    was = written(m)
    out = ask(m, off("Dentist", cal=cal), add("Dentist", 14, 15, cal=cal))
    assert written(m) == was and out["said"].startswith("Nothing changed. Nothing to change: “Dentist”"), out


@BOTH
def test_one_with_a_note_of_its_own_is_replaced_and_undo_brings_it_back(m, cal):
    def notes():
        return str([e for e in m.gmail.events.values() if e["status"] != "cancelled"] + family(m, "Dentist"))
    seed(m, cal, extra="bring the forms")
    ask(m, off("Dentist", cal=cal), add("Dentist", 14, 15, cal=cal))
    assert on(m, cal) == [""] and "bring the forms" not in notes()
    assert m.undo()["status"] == "undone" and on(m, cal) == [""] and "bring the forms" in notes()


@pytest.mark.parametrize("cal, other", [("gmail", "family"), ("family", "gmail")])
def test_from_one_calendar_to_the_other(m, cal, other):
    seed(m, cal)
    out = ask(m, off("Dentist", cal=cal), new(other))
    assert out["status"] == "executed" and (on(m, cal), on(m, other)) == ([], [ROOM]), out


@BOTH
def test_one_day_of_a_series(m, cal):
    weekly(m, cal)
    out = ask(m, off("Swim", cal=cal), {**add("Swim", 17, 18, cal=cal), "location": ROOM}, words="swim today is odd")
    assert out["status"] == "executed" and ROOM in on(m, cal, "Swim"), out
    assert times(m, cal)[:2] == ["11 17", "18 17"]
    assert m.undo()["status"] == "undone" and times(m, cal)[:2] == ["11 17", "18 17"]
    assert ROOM not in on(m, cal, "Swim")


@BOTH
@pytest.mark.parametrize("works", [True, False])
def test_a_series_ended_and_put_in_again(m, cal, works, monkeypatch):
    weekly(m, cal)
    if not works:
        monkeypatch.setattr(m.gmail, "insert", lambda *a: caldav.Outcome("denied", 403))
        m.icloud.force_status = 403
    out = ask(m, change(cal, "end_series", "Swim", dates="2026-11-11"),
              {**add("Swim", 17, 18, cal=cal), "op": "add_series", "days": "WE", "location": ROOM},
              words="put swim in again every week from now on")
    assert (ROOM in on(m, cal, "Swim")) is works, out
    if works:
        assert out["status"] == "executed" and times(m, cal)[0] == "11 17"
    else:
        assert times(m, cal)[:2] == ["11 17", "18 17"] and "couldn't be added, so I left the old one" in out["said"]


@BOTH
def test_a_new_one_that_is_refused_leaves_the_old_one(m, cal, monkeypatch):
    seed(m, cal)
    was = written(m)
    if cal == "gmail":
        monkeypatch.setattr(m.gmail, "insert", lambda *a: caldav.Outcome("denied", 403))
    else:
        m.icloud.force_status = 403
    out = ask(m, off("Dentist", cal=cal), new(cal))
    assert written(m) == was and "the new one couldn't be added, so I left the old one on" in out["said"], out
    assert "Nothing changed" in out["said"], out


@BOTH
def test_an_old_one_that_will_not_go_leaves_both_and_undo_the_old_one(m, cal, monkeypatch):
    seed(m, cal)
    with monkeypatch.context() as mp:
        mp.setattr(m.gmail if cal == "gmail" else m.client, "drop" if cal == "gmail" else "remove_at",
                   lambda *a: caldav.Outcome("denied", 403))
        out = ask(m, off("Dentist", cal=cal), new(cal))
    assert sorted(on(m, cal)) == ["", ROOM] and "Not done: Take off" in out["said"], out
    m.undo()
    assert on(m, cal) == [""]


@pytest.mark.parametrize("lands", [True, False])
def test_an_answer_lost_on_the_new_one_is_read_before_the_old_one_goes(m, lands):
    seed(m, "family")
    put_new = m.client.put_new

    def lost(href, ics):
        m.client.put_new = put_new
        if lands:
            put_new(href, ics)
        return caldav.Outcome("unknown")
    m.client.put_new = lost
    ask(m, off("Dentist", cal="family"), new("family"))
    assert "" in on(m, "family")                             # never off while the new one isn't known
    for _ in range(4):
        m.clock.advance(seconds=120)
        m.c.tick()
    assert on(m, "family") == [ROOM]


def test_one_changed_at_that_moment_is_read_again_and_replaced(m):
    seed(m, "gmail")
    real, drop = m.gmail.insert, m.gmail.drop

    def edited(address, event):
        got = real(address, event)
        m.gmail.drop = lambda a, uid, etag: (setattr(m.gmail, "drop", drop), m.gmail._bump("old"),
                                             m.gmail.events["old"].update(description="new note"),
                                             drop(a, uid, etag))[-1]
        return got
    m.gmail.insert = edited
    ask(m, off("Dentist"), new("gmail"))
    for _ in range(3):
        m.c.tick()
    assert on(m, "gmail") == [ROOM], m.seen()


def test_a_place_an_event_is_moved_from_is_free_for_a_new_one(m):
    seed(m, "gmail")
    out = ask(m, move("Dentist", 16, 17), new("gmail"))
    assert out["status"] == "executed" and gmail(m, "Dentist") == [("11 14", "11 15"), ("11 16", "11 17")], out


def test_one_that_stays_is_still_already_there(m):
    seed(m, "gmail")
    put(m, "vet", "Vet", 9, 10)
    out = ask(m, off("Vet"), add("Dentist", 14, 15))
    assert "Already there, nothing added" in out["said"] and on(m, "gmail") == [""] and not gmail(m, "Vet"), out


def test_a_new_one_that_waits_for_his_tap_keeps_the_old_one_until_then(m):
    seed(m, "gmail")
    seed(m, "family")                                        # one like it on the other calendar: his to decide
    out = ask(m, off("Dentist"), new("gmail"))
    assert on(m, "gmail") == [""] and "an event like it is already at that time" in out["said"], out
    m.tap("Add anyway")
    for _ in range(3):
        m.c.tick()
    assert on(m, "gmail") == [ROOM] and on(m, "family") == [""], m.seen()

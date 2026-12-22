"""A second fix to the same message goes through.

He asks for a change, sees it is wrong, and Cain hands over a corrected one naming the same message. It was answered
"already ... Nothing more was done" on three days running: a copy left at its old time, a stay one day too long, and
the drives around a cancelled appointment. A different change now runs as its own request, with its own receipt and
undo; the same one again writes nothing, and nothing is left out without a word. All names are invented.
"""
import json

import pytest

from harness import corrections
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import PT_ID, TZ, Morning, at, change, nothing_he_shouldnt_see, plain_prompt  # noqa: F401

pytestmark = pytest.mark.cain_builds


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def hand(m, mid, *changes):
    out = m.handover(paired=OWNER, message=mid, change={"changes": [dict(c, every="", kind="") for c in changes]})
    nothing_he_shouldnt_see(m, out)
    return out


def add(title, h1, h2, day=11, cal="gmail"):
    return change(cal, "add", title, dates="", start=at(h1, day=day).isoformat(), end=at(h2, day=day).isoformat())


def move(title, h1, h2, day=11, cal="gmail"):
    return change(cal, "move", title, start=at(h1, day=day).isoformat(), end=at(h2, day=day).isoformat())


def off(title, cal="gmail", dates="2026-11-11"):
    return change(cal, "remove", title, dates=dates)


def gmail(m, title):
    """Each one of that name on Gmail: its start and end as (day, hour)."""
    def when(side):
        return side.get("date") or side["dateTime"][8:13].replace("T", " ")
    return sorted((when(e["start"]), when(e["end"])) for e in m.gmail.events.values()
                  if e.get("summary") == title and e.get("status") != "cancelled")


def family(m, title):
    return [ics for _, ics in m.icloud.events.values() if f"SUMMARY:{title}" in ics]


def put(m, uid, title, h1, h2):
    m.gmail.events[uid] = {"id": uid, "summary": title, "status": "confirmed", "etag": '"5"',
                           "start": {"dateTime": at(h1).isoformat(), "timeZone": TZ},
                           "end": {"dateTime": at(h2).isoformat(), "timeZone": TZ}}


def written(m):
    return json.dumps([m.gmail.events, sorted(m.icloud.events.items())], sort_keys=True, default=str)


# -- the three failures, replayed ------------------------------------------------------------------------------------

def test_the_copy_left_at_its_old_time_moves_on_the_second_handover(m):
    hand(m, m.he_says("haircut 10 to 11, on both calendars"), add("Haircut", 10, 11),
         add("Alex at the barber", 10, 11, cal="family"))
    mid = m.he_says("haircut moved to noon")
    assert hand(m, mid, move("Haircut", 12, 13))["status"] == "executed"
    out = hand(m, mid, move("Alex at the barber", 12, 13, cal="family"))
    assert out["status"] == "executed" and out["said"].startswith("Done. Moved"), out
    assert "Haircut" not in out["said"], "the first change's receipt isn't said again"
    ics, = family(m, "Alex at the barber")
    assert "DTSTART:20261111T170000Z" in ics and "DTEND:20261111T180000Z" in ics, ics
    assert gmail(m, "Haircut") == [("11 12", "11 13")]


def test_a_stay_added_a_day_too_long_is_shortened(m):
    mid = m.he_says("the coast stay is booked")
    stay = change("gmail", "add", "Coast stay", dates="", start="2026-11-15", end="2026-11-22")
    copy = {**stay, "calendar": "family", "title": "Family - Coast stay"}
    assert hand(m, mid, stay, copy)["status"] == "executed"
    fix = [{**c, "op": "move", "dates": "2026-11-15", "end": "2026-11-21"} for c in (stay, copy)]
    out = hand(m, mid, *fix)
    assert out["status"] == "executed", out
    assert gmail(m, "Coast stay") == [("2026-11-15", "2026-11-22")]             # Google's end is the day after
    ics, = family(m, "Family - Coast stay")
    assert "DTEND;VALUE=DATE:20261122" in ics, ics


def test_the_drives_around_a_cancelled_appointment_come_off_after_it(m):
    for uid, title, h1, h2 in (("d1", "Drive there", 14, 15), ("c1", "Checkup", 15, 16),
                               ("d2", "Drive home", 16, 17)):
        put(m, uid, title, h1, h2)
    mid = m.he_says("my checkup today is cancelled")
    assert hand(m, mid, off("Checkup"))["status"] == "executed"
    # Cain builds the whole of it again: what's off already is said, never looked for a second time.
    out = hand(m, mid, off("checkup"), off("Drive there"), off("Drive home"))
    assert out["status"] == "executed" and "Already done from that message" in out["said"], out
    assert not gmail(m, "Drive there") + gmail(m, "Drive home") + gmail(m, "Checkup")


# -- never written twice ---------------------------------------------------------------------------------------------

def test_the_same_change_again_writes_nothing_first_or_second(m):
    mid = m.he_says("PT is at 11:30")
    first, second = move("PT", 11, 12), move("PT", 15, 16)
    hand(m, mid, first)
    now = written(m)
    spelled = {**first, "title": " pt ", "start": "2026-11-11T16:00:00+00:00"}      # the same, built anew
    for again in (first, spelled):
        out = hand(m, mid, again)
        assert out["status"] == "already" and "(it's done). Nothing more was done." in out["said"], out
    assert written(m) == now
    assert hand(m, mid, second)["status"] == "executed" and m.gmail_times(PT_ID) == ("15:00", "16:00")
    now = written(m)
    assert hand(m, mid, second)["status"] == "already"
    late = hand(m, mid, first)                              # a late retry of the first never undoes the correction
    assert late["status"] == "already" and "another change from that message was made after it" in late["said"], late
    assert written(m) == now
    assert len(m.ledger.db.execute("SELECT 1 FROM calendar_changes").fetchall()) == 2


def test_a_corrected_add_never_leaves_two(m):
    mid = m.he_says("dentist this afternoon")
    hand(m, mid, add("Dentist", 14, 15))
    for wrong in (add("Dentist appointment", 15, 16), {**add("Dentist", 14, 15), "location": "12 Example Rd"}):
        out = hand(m, mid, wrong)
        assert out["status"] == "refused" and "hand over a move of it" in out["said"], out
        assert gmail(m, "Dentist") == [("11 14", "11 15")] and not gmail(m, "Dentist appointment")
    assert hand(m, mid, off("Dentist"), {**add("Dentist", 14, 15), "location": "12 Example Rd"})["status"] == "refused"
    assert len(gmail(m, "Dentist")) == 1                    # never taken off with nothing in its place
    both = hand(m, mid, add("Dentist", 14, 15), add("Dentist", 9, 10, day=12))     # he does want two
    assert both["status"] == "executed", both
    assert gmail(m, "Dentist") == [("11 14", "11 15"), ("12 09", "12 10")]


def test_taken_off_and_added_at_another_time_then_back(m):
    mid = m.he_says("dentist this afternoon")
    hand(m, mid, add("Dentist", 14, 15))
    assert hand(m, mid, off("Dentist"), add("Dentist", 16, 17))["status"] == "executed"
    assert gmail(m, "Dentist") == [("11 16", "11 17")]
    out = hand(m, mid, off("Dentist"), add("Dentist", 14, 15))      # both parts done before, neither stands now
    assert out["status"] == "executed" and "Already done" not in out["said"], out
    assert gmail(m, "Dentist") == [("11 14", "11 15")]


def test_moved_then_taken_off_it_can_be_added_on_another_day(m):
    mid = m.he_says("dentist this afternoon")
    hand(m, mid, add("Dentist", 14, 15))
    hand(m, mid, {**move("Dentist", 14, 15, day=12), "dates": "2026-11-11"})
    assert hand(m, mid, add("Dentist", 14, 15, day=13))["status"] == "refused"      # it's still on the 12th
    assert hand(m, mid, off("Dentist", dates="2026-11-12"))["status"] == "executed"
    assert hand(m, mid, add("Dentist", 14, 15, day=13))["status"] == "executed"
    assert gmail(m, "Dentist") == [("13 14", "13 15")]


def test_a_removal_done_already_never_takes_off_another_of_that_name(m):
    put(m, "s1", "Checkup", 9, 10)
    put(m, "x1", "Errand", 13, 14)
    mid = m.he_says("checkup is off, and the errand")
    hand(m, mid, off("Checkup"))
    put(m, "s2", "Checkup", 16, 17)                                # one he made since, by hand
    out = hand(m, mid, off("Checkup"), off("Errand"))
    assert out["status"] == "executed" and not gmail(m, "Errand"), out
    assert gmail(m, "Checkup") == [("11 16", "11 17")]
    m.gmail.events["s3"] = {**m.gmail.events["s2"], "id": "s3", "start": {"dateTime": at(9, day=12).isoformat()},
                            "end": {"dateTime": at(10, day=12).isoformat()}}
    out = hand(m, mid, off("Checkup", dates="2026-11-11,2026-11-12"))       # one of its two dates is done
    assert out["status"] == "executed" and "(Nov 11)" in out["said"], out
    assert gmail(m, "Checkup") == [("11 16", "11 17")]


# -- never beside a card, a write or an undo -------------------------------------------------------------------------

def test_a_change_arriving_with_a_card_open_waits_for_his_choice(m):
    put(m, "own", "Dentist appointment", 15, 16)
    mid = m.he_says("add the dentist")
    assert hand(m, mid, add("Dentist", 15, 16))["status"] == "waiting for his tap"
    assert "its card is waiting for his choice" in hand(m, mid, add("Dentist", 15, 16))["said"]
    out = hand(m, mid, move("PT", 9, 10))
    assert out["status"] == "busy" and "Not started" in out["said"] and "again once that's settled" in out["said"], out
    assert m.gmail_times(PT_ID) == ("12:00", "13:00")
    m.c.outbox.flush()
    m.tap("Add anyway")
    for _ in range(3):
        m.c.tick()
    assert hand(m, mid, move("PT", 9, 10))["status"] == "executed"
    assert m.gmail_times(PT_ID) == ("09:00", "10:00") and len(gmail(m, "Dentist")) == 1


def test_after_his_tap_the_same_request_again_is_only_done(m):
    put(m, "own", "Dentist appointment", 15, 16)
    mid = m.he_says("add the dentist, and the vet at 5")
    hand(m, mid, add("Dentist", 15, 16), add("Vet", 17, 18))
    m.c.outbox.flush()
    m.tap("Apply")
    for _ in range(3):
        m.c.tick()
    out = hand(m, mid, add("Vet", 17, 18), add("Dentist", 15, 16))
    assert out["status"] == "already" and "(it's done)" in out["said"], out
    assert len(gmail(m, "Dentist")) == len(gmail(m, "Vet")) == 1


def test_a_card_he_turned_down_is_not_offered_again(m):
    put(m, "own", "Dentist appointment", 15, 16)
    mid = m.he_says("add the dentist, and the vet at 5")
    assert hand(m, mid, add("Dentist", 15, 16), add("Vet", 17, 18))["status"] == "waiting for his tap"
    m.c.outbox.flush()
    m.tap("Leave it")
    m.c.tick()
    out = hand(m, mid, add("Dentist", 16, 17), move("Vet", 18, 19))              # nor in another shape, with no card
    assert out["status"] == "executed" and "He turned down a card about that" in out["said"], out
    assert out["buttons"] == []
    assert gmail(m, "Vet") == [("11 18", "11 19")] and not gmail(m, "Dentist")


@pytest.mark.parametrize("state", ["sending", "undoing"])
def test_a_change_arriving_during_a_write_or_an_undo_is_not_started(m, state):
    mid = m.he_says("PT is at 11")
    hand(m, mid, move("PT", 11, 12))
    column = "state" if state == "sending" else "undo_state"
    m.cc.run_pending = lambda **kw: None                           # still being written, as far as the record says
    m.ledger.db.execute(f"UPDATE calendar_changes SET {column}=?", (state,))
    out = hand(m, mid, move("PT", 15, 16))
    assert out["status"] == "busy" and "still being made or undone" in out["said"], out
    assert m.gmail_times(PT_ID) == ("11:00", "12:00")
    assert len(m.ledger.db.execute("SELECT 1 FROM jobs WHERE message_id<0").fetchall()) == 0


# -- undo and restart ------------------------------------------------------------------------------------------------

def test_each_part_is_undone_alone_newest_first(m):
    mid = m.he_says("PT is at 11, and add the vet")
    hand(m, mid, add("Vet", 17, 18))
    hand(m, mid, move("PT", 11, 12))
    assert m.undo(mid)["status"] == "undone"
    assert m.gmail_times(PT_ID) == ("12:00", "13:00") and len(gmail(m, "Vet")) == 1
    again = hand(m, mid, move("PT", 11, 12))
    assert again["status"] == "already" and "has been undone since" in again["said"], again
    assert m.undo(mid, "and the vet too")["status"] == "undone"
    assert gmail(m, "Vet") == []


def test_the_first_part_is_undone_and_the_second_stands(m):
    mid = m.he_says("PT is at 11, and add the vet")
    hand(m, mid, add("Vet", 17, 18))
    hand(m, mid, move("PT", 11, 12))
    first = m.ledger.db.execute("SELECT proposal_id FROM calendar_changes ORDER BY created_at, rowid").fetchone()[0]
    m.ledger.db.execute("UPDATE calendar_changes SET undo_state='requested' WHERE proposal_id=?", (first,))
    for _ in range(3):
        m.c.tick()
    assert gmail(m, "Vet") == [] and m.gmail_times(PT_ID) == ("11:00", "12:00")


def test_undone_then_corrected_from_the_same_message(m):
    mid = m.he_says("dentist this afternoon")
    hand(m, mid, add("Dentist", 14, 15))
    assert m.undo(mid)["status"] == "undone"
    assert hand(m, mid, add("Dentist", 15, 16))["status"] == "executed"
    assert gmail(m, "Dentist") == [("11 15", "11 16")]


def test_a_restart_between_taking_it_and_writing_it_neither_loses_nor_doubles_it(m, monkeypatch):
    mid = m.he_says("PT is at 11, and the vet at 5")
    hand(m, mid, move("PT", 11, 12))
    real = m.c.runner.start_pending
    monkeypatch.setattr(m.c.runner, "start_pending", lambda **kw: [])
    assert not hand(m, mid, add("Vet", 17, 18)) and gmail(m, "Vet") == []       # taken, then the App stops
    m.c._handover_jobs.clear()
    asked = hand(m, mid, add("Vet", 17, 18))
    assert asked["status"] == "already" and "it's being done" in asked["said"], asked
    assert hand(m, mid, add("Vet", 18, 19))["status"] == "busy"
    monkeypatch.setattr(m.c.runner, "start_pending", real)
    m.c.startup()
    for _ in range(4):
        m.c.tick()
    assert gmail(m, "Vet") == [("11 17", "11 18")]
    assert hand(m, mid, add("Vet", 17, 18))["status"] == "already" and len(gmail(m, "Vet")) == 1


# -- as before ------------------------------------------------------------------------------------------------------

def test_a_request_that_ended_with_nothing_done_runs_again_in_place(m):
    mid = m.he_says("move the lesson to 3")
    assert hand(m, mid, move("Lesson", 15, 16))["status"] in ("needs_clarification", "no_action", "not a change")
    assert hand(m, mid, move("PT", 15, 16))["status"] == "executed"
    assert len(m.ledger.db.execute("SELECT 1 FROM jobs").fetchall()) == 1
    # And a correction that ends in a question is answered in its own place too, never beside it.
    assert hand(m, mid, move("Lesson", 9, 10))["status"] in ("needs_clarification", "no_action", "not a change")
    assert hand(m, mid, move("PT", 9, 10))["status"] == "executed" and m.gmail_times(PT_ID) == ("09:00", "10:00")
    assert len(m.ledger.db.execute("SELECT 1 FROM jobs").fetchall()) == 2


def test_a_correction_in_a_new_message_is_its_own_request(m):
    hand(m, m.he_says("PT is at 11"), move("PT", 11, 12))
    assert hand(m, m.he_says("no, 3"), move("PT", 15, 16))["status"] == "executed"
    assert m.gmail_times(PT_ID) == ("15:00", "16:00")
    assert m.ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE 'job_parent:%'").fetchone() is None


def test_the_stable_form():
    a = add("Vet", 17, 18)
    assert corrections.form(a) == corrections.form({**a, "every": "1", "start": "2026-11-11T22:00:00+00:00"})
    assert corrections.form(a) != corrections.form({**a, "title": "VET"})            # an add writes its title
    assert corrections.form(off("PT")) == corrections.form(off(" pt"))
    for key, value in (("location", "12 Example Rd"), ("end", at(19).isoformat()), ("calendar", "family")):
        assert corrections.form(a) != corrections.form({**a, key: value})

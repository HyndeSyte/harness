"""A second fix to the same message goes through.

Cain's corrected change for a message whose request was done was answered "already ... Nothing more was done". A
different change now runs as its own request, with its own receipt and undo; the same one again writes nothing, and
nothing is left out without a word. All names are invented.
"""
import json

import pytest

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


def ends(m, status, mid, *changes, said=""):
    out = hand(m, mid, *changes)
    assert out["status"] == status and said in out["said"], out
    return out


def told(m, words, *changes):
    """His message, and Cain's first change for it."""
    mid = m.he_says(words)
    hand(m, mid, *changes)
    return mid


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


def put(m, uid, title, h1, h2, day=11):
    m.gmail.events[uid] = {"id": uid, "summary": title, "status": "confirmed", "etag": '"5"',
                           "start": {"dateTime": at(h1, day=day).isoformat(), "timeZone": TZ},
                           "end": {"dateTime": at(h2, day=day).isoformat(), "timeZone": TZ}}


def written(m):
    return json.dumps([m.gmail.events, sorted(m.icloud.events.items())], sort_keys=True, default=str)


def test_the_copy_left_at_its_old_time_moves_on_the_second_handover(m):
    told(m, "haircut 10 to 11, on both calendars", add("Haircut", 10, 11),
         add("Alex at the barber", 10, 11, cal="family"))
    mid = told(m, "haircut moved to noon", move("Haircut", 12, 13))
    out = ends(m, "executed", mid, move("Alex at the barber", 12, 13, cal="family"), said="Done. Moved")
    assert "Haircut" not in out["said"], "the first change's receipt isn't said again"
    ics, = family(m, "Alex at the barber")
    assert "DTSTART:20261111T170000Z" in ics and "DTEND:20261111T180000Z" in ics, ics
    assert gmail(m, "Haircut") == [("11 12", "11 13")]


def test_a_stay_added_a_day_too_long_is_shortened(m):
    mid = m.he_says("the coast stay is booked")
    stay = change("gmail", "add", "Coast stay", dates="", start="2026-11-15", end="2026-11-22")
    copy = {**stay, "calendar": "family", "title": "Family - Coast stay"}
    ends(m, "executed", mid, stay, copy)
    ends(m, "executed", mid, *({**c, "op": "move", "dates": "2026-11-15", "end": "2026-11-21"} for c in (stay, copy)))
    assert gmail(m, "Coast stay") == [("2026-11-15", "2026-11-22")]             # Google's end is the day after
    ics, = family(m, "Family - Coast stay")
    assert "DTEND;VALUE=DATE:20261122" in ics, ics


@pytest.mark.parametrize("cal", ["gmail", "family"])
def test_a_stay_added_again_shorter_comes_off_whole(m, cal):
    def stay(first):
        return change(cal, "add", "Coast stay", dates="", start=f"2026-11-{first}", end="2026-11-21")

    def days(first):
        return off("Coast stay", cal=cal, dates=",".join(f"2026-11-{d}" for d in range(first, 22)))
    mid = told(m, "the coast stay is booked", stay(15))
    ends(m, "executed", mid, days(15))
    ends(m, "executed", mid, stay(16))
    ends(m, "executed", mid, days(16))
    assert not gmail(m, "Coast stay") + family(m, "Coast stay")
    ends(m, "already", mid, days(17))                       # off now, so each day is done


def test_the_drives_around_a_cancelled_appointment_come_off_after_it(m):
    for uid, title, h1, h2 in (("d1", "Drive there", 14, 15), ("c1", "Checkup", 15, 16),
                               ("d2", "Drive home", 16, 17)):
        put(m, uid, title, h1, h2)
    mid = told(m, "my checkup today is cancelled", off("Checkup"))
    # Cain builds the whole of it again: what's off already is said, never looked for a second time.
    ends(m, "executed", mid, off("checkup"), off("Drive there"), off("Drive home"), said="Already done from")
    assert not gmail(m, "Drive there") + gmail(m, "Drive home") + gmail(m, "Checkup")


def test_the_same_change_again_writes_nothing_first_or_second(m):
    mid = m.he_says("PT is at 11:30")
    first, second = move("PT", 11, 12), move("PT", 15, 16)
    hand(m, mid, first)
    now = written(m)
    spelled = {**first, "title": " pt ", "start": "2026-11-11T16:00:00+00:00"}      # the same, built anew
    for again in (first, spelled):
        ends(m, "already", mid, again, said="(it's done). Nothing more was done.")
    assert written(m) == now
    ends(m, "executed", mid, second)
    assert m.gmail_times(PT_ID) == ("15:00", "16:00")
    now = written(m)
    ends(m, "already", mid, second)
    ends(m, "already", mid, first, said="another change from that message was made after")
    assert written(m) == now
    assert len(m.ledger.db.execute("SELECT 1 FROM calendar_changes").fetchall()) == 2


def test_a_corrected_add_never_leaves_two(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    for wrong in (add("Dentist appointment", 15, 16), {**add("Dentist", 14, 15), "location": "12 Example Rd"}):
        ends(m, "refused", mid, wrong, said="hand over a move of it")
        assert gmail(m, "Dentist") == [("11 14", "11 15")] and not gmail(m, "Dentist appointment")
    ends(m, "refused", mid, off("Dentist"), {**add("Dentist", 14, 15), "location": "12 Example Rd"})
    assert len(gmail(m, "Dentist")) == 1                    # never taken off with nothing in its place
    ends(m, "executed", mid, add("Dentist", 14, 15), add("Dentist", 9, 10, day=12))         # he does want two
    assert gmail(m, "Dentist") == [("11 14", "11 15"), ("12 09", "12 10")]


def test_taken_off_and_added_at_another_time_then_back(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    ends(m, "executed", mid, off("Dentist"), add("Dentist", 16, 17))
    assert gmail(m, "Dentist") == [("11 16", "11 17")]
    out = ends(m, "executed", mid, off("Dentist"), add("Dentist", 14, 15))      # both done before, neither stands now
    assert "Already done" not in out["said"], out
    assert gmail(m, "Dentist") == [("11 14", "11 15")]


def test_a_removal_done_already_never_takes_off_another_of_that_name(m):
    put(m, "s1", "Checkup", 9, 10)
    put(m, "x1", "Errand", 13, 14)
    mid = told(m, "checkup is off, and the errand", off("Checkup"))
    put(m, "s2", "Checkup", 16, 17)                                # one he made since, by hand
    ends(m, "executed", mid, off("Checkup"), off("Errand"))
    assert gmail(m, "Checkup") == [("11 16", "11 17")] and not gmail(m, "Errand")
    put(m, "s3", "Checkup", 9, 10, day=12)
    ends(m, "executed", mid, off("Checkup", dates="2026-11-11,2026-11-12"), said="(Nov 11)")        # one is done
    assert gmail(m, "Checkup") == [("11 16", "11 17")]


def test_a_retry_of_a_request_that_was_part_done_never_undoes_a_later_fix(m):
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    both = move("PT", 11, 12), add("Vet", 17, 18)
    ends(m, "executed", mid, *both, said="Already done from that message")
    hand(m, mid, move("PT", 15, 16))
    ends(m, "already", mid, *both)
    assert m.gmail_times(PT_ID) == ("15:00", "16:00")


@pytest.mark.parametrize("mine, other", [("gmail", "family"), ("family", "gmail")])
def test_one_of_that_name_taken_off_the_other_calendar_is_another_event(m, mine, other):
    told(m, "dentist at 9", add("Dentist", 9, 10, cal=other))
    mid = told(m, "dentist this afternoon, not this morning", add("Dentist", 14, 15, cal=mine))
    ends(m, "executed", mid, off("Dentist", cal=other))
    ends(m, "refused", mid, add("Dentist", 15, 16, cal=mine))
    assert len(gmail(m, "Dentist") + family(m, "Dentist")) == 1


def test_one_of_that_name_taken_off_its_old_day_is_another_event(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    hand(m, mid, {**move("Dentist", 14, 15, day=12), "dates": "2026-11-11"})
    put(m, "own", "Dentist", 9, 10)
    ends(m, "executed", mid, off("Dentist"))
    ends(m, "refused", mid, add("Dentist", 14, 15, day=13))
    assert gmail(m, "Dentist") == [("12 14", "12 15")]
    ends(m, "executed", mid, off("Dentist", dates="2026-11-12"))
    ends(m, "executed", mid, add("Dentist", 14, 15, day=13))
    assert gmail(m, "Dentist") == [("13 14", "13 15")]


def test_after_a_move_it_is_never_taken_off_with_nothing_in_its_place(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    hand(m, mid, move("Dentist", 16, 17))
    new = {**add("Dentist", 16, 17), "location": "12 Example Rd"}
    ends(m, "refused", mid, off("Dentist"), new)
    assert len(gmail(m, "Dentist")) == 1
    m.gmail.events[next(k for k, e in m.gmail.events.items() if e.get("summary") == "Dentist")]["start"][
        "dateTime"] = at(13).isoformat()                    # he has moved it himself since: the calendar says where
    ends(m, "executed", mid, off("Dentist"), new)
    assert gmail(m, "Dentist") == [("11 16", "11 17")]


def test_a_series_or_a_moved_event_is_not_added_beside_itself(m):
    swim = {**add("Swim", 17, 18), "op": "add_series", "days": "WE", "until": "2026-12-16"}
    mid = told(m, "PT is at 11, and swim every Wednesday at 5", move("PT", 11, 12), swim)
    for wrong in (add("PT", 15, 16), add("Swim", 18, 19), {**swim, "start": at(18).isoformat(),
                                                           "end": at(19).isoformat()}):
        ends(m, "refused", mid, wrong)
    ends(m, "already", mid, {**swim, "start": "2026-11-11T22:00:00Z"}, move("PT", 11, 12))
    assert gmail(m, "Swim") == [("11 17", "11 18")] and m.gmail_times(PT_ID) == ("11:00", "12:00")


def test_a_calendar_that_cannot_be_read_starts_nothing(m, monkeypatch):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    monkeypatch.setattr(m.cc.google, "look", lambda *a: ("unknown", None))
    ends(m, "busy", mid, add("Dentist", 15, 16), said="couldn't read that calendar")
    assert len(gmail(m, "Dentist")) == 1


def test_a_message_that_is_itself_a_part_shares_the_first_ones_requests(m):
    told(m, "PT is at 11", move("PT", 11, 12))
    mid = told(m, "and the dentist at 2", add("Dentist", 14, 15))
    root, part = (r[0] for r in m.ledger.db.execute("SELECT id FROM jobs ORDER BY message_id").fetchall())
    m.ledger.set_meta(f"job_parent:{part}", root)           # as one sent while a change was being written
    m.ledger.set_meta(f"job_parts:{root}", json.dumps([part]))
    out = ends(m, "executed", mid, add("Dentist", 14, 15), add("Vet", 17, 18), said="Already done from that message")
    new = json.loads(m.ledger.get_meta(f"job_parts:{root}"))[1]
    assert m.ledger.get_meta(f"job_parent:{new}") == root and "Vet" in out["said"]


def test_a_change_arriving_with_a_card_open_waits_for_his_choice(m):
    put(m, "own", "Dentist appointment", 15, 16)
    mid = m.he_says("add the dentist, and the vet at 5")
    both = add("Dentist", 15, 16), add("Vet", 17, 18)
    ends(m, "waiting for his tap", mid, *both)
    ends(m, "already", mid, *both, said="its card is waiting for his choice")
    ends(m, "busy", mid, move("PT", 9, 10), said="again once that's settled")
    assert m.gmail_times(PT_ID) == ("12:00", "13:00")
    m.c.outbox.flush()
    m.tap("Apply")
    for _ in range(3):
        m.c.tick()
    ends(m, "already", mid, *both[::-1], said="(it's done)")
    ends(m, "executed", mid, move("PT", 9, 10))
    assert m.gmail_times(PT_ID) == ("09:00", "10:00")
    assert len(gmail(m, "Dentist")) == len(gmail(m, "Vet")) == 1


def test_a_card_he_turned_down_is_not_offered_again(m):
    put(m, "own", "Dentist appointment", 15, 16)
    mid = m.he_says("add the dentist, and the vet at 5")
    ends(m, "waiting for his tap", mid, add("Dentist", 15, 16), add("Vet", 17, 18))
    m.c.outbox.flush()
    m.tap("Leave it")
    m.c.tick()
    out = ends(m, "executed", mid, add("Dentist", 16, 17), move("Vet", 18, 19), said="He turned down a card")
    assert out["buttons"] == []
    ends(m, "already", mid, add("Dentist", 16, 17), said="(he turned down its card)")
    assert gmail(m, "Vet") == [("11 18", "11 19")] and not gmail(m, "Dentist")


@pytest.mark.parametrize("state", ["sending", "undoing"])
def test_a_change_arriving_during_a_write_or_an_undo_is_not_started(m, state):
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    column = "state" if state == "sending" else "undo_state"
    m.cc.run_pending = lambda **kw: None                           # still being written, as far as the record says
    m.ledger.db.execute(f"UPDATE calendar_changes SET {column}=?", (state,))
    ends(m, "busy", mid, move("PT", 15, 16), said="still being made or undone")
    assert m.gmail_times(PT_ID) == ("11:00", "12:00")
    assert len(m.ledger.db.execute("SELECT 1 FROM jobs WHERE message_id<0").fetchall()) == 0


def test_each_part_is_undone_alone_newest_first(m):
    mid = told(m, "PT is at 11, and add the vet", add("Vet", 17, 18))
    hand(m, mid, move("PT", 11, 12))
    assert m.undo(mid)["status"] == "undone"
    assert m.gmail_times(PT_ID) == ("12:00", "13:00") and len(gmail(m, "Vet")) == 1
    ends(m, "already", mid, move("PT", 11, 12), said="has been undone since")
    assert m.undo(mid, "and the vet too")["status"] == "undone" and gmail(m, "Vet") == []
    ends(m, "executed", mid, add("Vet", 15, 16))
    assert gmail(m, "Vet") == [("11 15", "11 16")]


def test_the_first_part_is_undone_and_the_second_stands(m):
    mid = told(m, "PT is at 11, and add the vet", add("Vet", 17, 18))
    hand(m, mid, move("PT", 11, 12))
    m.ledger.db.execute("UPDATE calendar_changes SET undo_state='requested' WHERE rowid="
                        "(SELECT MIN(rowid) FROM calendar_changes)")
    for _ in range(3):
        m.c.tick()
    assert gmail(m, "Vet") == [] and m.gmail_times(PT_ID) == ("11:00", "12:00")


def test_a_restart_between_taking_it_and_writing_it_neither_loses_nor_doubles_it(m, monkeypatch):
    mid = told(m, "PT is at 11, and the vet at 5", move("PT", 11, 12))
    real = m.c.runner.start_pending
    monkeypatch.setattr(m.c.runner, "start_pending", lambda **kw: [])
    assert not hand(m, mid, add("Vet", 17, 18)) and gmail(m, "Vet") == []       # taken, then the App stops
    m.c._handover_jobs.clear()
    ends(m, "already", mid, add("Vet", 17, 18), said="it's being done")
    ends(m, "busy", mid, add("Vet", 18, 19))
    monkeypatch.setattr(m.c.runner, "start_pending", real)
    m.c.startup()
    for _ in range(4):
        m.c.tick()
    assert gmail(m, "Vet") == [("11 17", "11 18")]
    ends(m, "already", mid, add("Vet", 17, 18))
    assert len(gmail(m, "Vet")) == 1


def test_a_request_that_ended_with_nothing_done_runs_again_in_place(m):
    mid = m.he_says("move the lesson to 3")
    assert hand(m, mid, move("Lesson", 15, 16))["status"] in ("needs_clarification", "no_action", "not a change")
    ends(m, "executed", mid, move("PT", 15, 16))
    assert len(m.ledger.db.execute("SELECT 1 FROM jobs").fetchall()) == 1
    # And a correction that ends in a question is answered in its own place too, never beside it.
    assert hand(m, mid, move("Lesson", 9, 10))["status"] in ("needs_clarification", "no_action", "not a change")
    ends(m, "executed", mid, move("PT", 9, 10))
    assert m.gmail_times(PT_ID) == ("09:00", "10:00")
    assert len(m.ledger.db.execute("SELECT 1 FROM jobs").fetchall()) == 2

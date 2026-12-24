"""A second fix to the same message goes through.

Cain's corrected change for a message whose request was done was answered "already ... Nothing more was done". A
different change now runs as its own request, with its own receipt and undo; the same one again writes nothing, and
nothing is left out without a word. All names are invented.
"""
import json
from datetime import date, datetime, timedelta, timezone

import pytest

from harness.undo_target import Asked
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import NY, PT_ID, TZ, Morning, at, change, nothing_he_shouldnt_see, plain_prompt  # noqa: F401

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


def swims(cal="gmail", h=17, day=11, until="2026-12-16"):
    return {**add("Swim", h, h + 1, day=day, cal=cal), "op": "add_series", "days": "WE", "until": until}


def listed(m, title, *days):
    """Google's list has each day of a series; the stand-in has those read by their id once.
    `days` count from Nov 1."""
    for uid, e in list(m.gmail.events.items()):
        if e.get("summary") == title and e.get("recurrence"):
            start = datetime.fromisoformat(e["start"]["dateTime"]).astimezone(NY)
            for d in days:
                at_ = (start + timedelta(days=d - start.day)).astimezone(timezone.utc)
                m.gmail.look("", f"{uid}_{at_:%Y%m%dT%H%M%SZ}")


def on_day(m, title, day, cal="gmail"):
    """The hours at which something of that name starts that day, read as the App reads it."""
    got, _ = m.cc._read(cal, [date(2026, 11, day)])
    return sorted(f.start.astimezone(NY).hour for f in got if f.title == title and f.first.day == day)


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


@pytest.mark.parametrize("cal", ["gmail", "family"])
def test_a_later_day_of_a_series_put_back_since_still_comes_off(m, cal):
    """The day taken off was one event; the series this message added since has that day too."""
    hand(m, m.he_says("swim on the 18th"), add("Swim", 17, 18, day=18, cal=cal))
    put(m, "x1", "Errand", 13, 14)
    mid = told(m, "no swim on the 18th, and swim every Wednesday, and no errand",
               off("Swim", cal=cal, dates="2026-11-18"))
    ends(m, "executed", mid, swims(cal))
    listed(m, "Swim", 18, 25)
    ends(m, "executed", mid, off("Swim", cal=cal, dates="2026-11-18"), off("Errand"))
    assert not gmail(m, "Errand") and not on_day(m, "Swim", 18, cal) and on_day(m, "Swim", 25, cal)
    now = written(m)
    ends(m, "already", mid, off("Swim", cal=cal, dates="2026-11-18"), swims(cal))         # that day is off it now
    assert written(m) == now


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
    assert m.undo("last")["status"] == "undone"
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


def test_restating_a_swap_never_takes_off_what_was_put_in(m):
    put(m, "own", "Dentist", 9, 10)
    put(m, "x1", "Errand", 13, 14)
    swap = off("Dentist"), add("Dentist", 16, 17)
    mid = told(m, "dentist is at 4 not 9, and no errand", *swap)
    ends(m, "executed", mid, *swap, off("Errand"))
    assert gmail(m, "Dentist") == [("11 16", "11 17")] and not gmail(m, "Errand")


def test_an_add_done_first_is_not_taken_off_by_the_swap_that_follows(m):
    put(m, "x1", "Errand", 13, 14)
    mid = told(m, "dentist is at 4 not 9, and no errand", add("Dentist", 16, 17))
    swap = off("Dentist"), add("Dentist", 16, 17), off("Errand")
    ends(m, "executed", mid, *swap, said="The one there is the one this asks for")
    assert gmail(m, "Dentist") == [("11 16", "11 17")] and not gmail(m, "Errand")
    put(m, "own", "Dentist", 9, 10)                        # one of his own as well: he says which
    assert "Which one?" in hand(m, mid, off("Dentist"), add("Dentist", 16, 17))["said"]
    assert len(gmail(m, "Dentist")) == 2


@pytest.mark.parametrize("cal", ["gmail", "family"])
def test_one_day_of_a_series_is_replaced_never_doubled(m, cal):
    """A later day than its first: taken off and put at another time, in one request or two."""
    mid = told(m, "swim every Wednesday", swims(cal))
    listed(m, "Swim", 11, 18, 25)

    def day_off(d):
        return off("Swim", cal=cal, dates=f"2026-11-{d}")

    def at_7(d):
        return add("Swim", 19, 20, day=d, cal=cal)
    ends(m, "refused", mid, at_7(18))
    ends(m, "refused", mid, day_off(18), at_7(25))                             # the 25th would have two
    ends(m, "refused", mid, day_off(18), swims(cal, 19))                       # and here every Wednesday
    ends(m, "executed", mid, day_off(18), at_7(18))
    assert on_day(m, "Swim", 18, cal) == [19] and on_day(m, "Swim", 25, cal) == [17]
    ends(m, "executed", mid, day_off(18))                                      # the one put there comes off too
    ends(m, "executed", mid, at_7(18))
    assert on_day(m, "Swim", 18, cal) == [19]


def test_a_series_ended_by_the_message_keeps_the_days_before(m):
    mid = told(m, "swim every Wednesday", swims("family"))
    ends(m, "executed", mid, {**off("Swim", cal="family", dates="2026-11-25"), "op": "end_series"})
    ends(m, "refused", mid, add("Swim", 19, 20, day=18, cal="family"))
    ends(m, "executed", mid, swims("family", 19, day=25))
    assert [on_day(m, "Swim", d, "family") for d in (18, 25)] == [[17], [19]]


def test_a_series_day_that_cannot_be_read_is_tried_never_called_done(m, monkeypatch):
    hand(m, m.he_says("swim on the 18th"), add("Swim", 17, 18, day=18))
    mid = told(m, "no swim on the 18th, and swim every Wednesday", off("Swim", dates="2026-11-18"))
    ends(m, "executed", mid, swims())
    real = m.cc.google.look
    monkeypatch.setattr(m.cc.google, "look", lambda a, uid: ("unknown", None) if "_" in uid else real(a, uid))
    listed(m, "Swim", 18)
    put(m, "x1", "Errand", 13, 14)
    out = hand(m, mid, off("Swim", dates="2026-11-18"), off("Errand"))
    assert out["status"] != "already" and "Already done" not in out["said"], out


def test_a_card_turned_down_is_about_its_calendar_and_what_it_would_do(m):
    put(m, "own", "Dentist appointment", 15, 16)
    mid = m.he_says("the dentist")
    ends(m, "waiting for his tap", mid, add("Dentist", 15, 16, cal="family"))
    m.c.outbox.flush()
    m.tap("Leave it")
    m.c.tick()
    ends(m, "already", mid, add("Dentist", 9, 10, cal="family"), said="(he turned down its card)")
    ends(m, "executed", mid, add("Dentist", 9, 10, day=12))
    assert gmail(m, "Dentist") == [("12 09", "12 10")] and not family(m, "Dentist")
    m.icloud.events.clear()
    hand(m, m.he_says("dentist on friday, family too"), add("Dentist", 9, 10, day=13, cal="family"))
    ends(m, "executed", mid, off("Dentist", cal="family", dates="2026-11-13"))
    assert not family(m, "Dentist")


def turned_down(m, card):
    """A message whose card for `card` he left, once something like it was there already."""
    put(m, "like", "Dentist appointment", 15, 16)
    mid = m.he_says("the dentist")
    ends(m, "waiting for his tap", mid, card)
    m.c.outbox.flush()
    m.tap("Leave it")
    m.c.tick()
    del m.gmail.events["like"]
    return mid


def test_a_swap_whose_new_half_he_turned_down_leaves_the_old_one(m):
    mid = turned_down(m, add("Dentist", 15, 16, cal="family"))
    hand(m, m.he_says("dentist at 9 on family"), add("Dentist", 9, 10, cal="family"))
    put(m, "x1", "Errand", 13, 14)
    swap = off("Dentist", cal="family"), add("Dentist", 17, 18, cal="family")
    out = ends(m, "executed", mid, *swap, off("Errand"), said="Not done either: taking off")
    assert len(family(m, "Dentist")) == 1 and not gmail(m, "Errand") and "turned down a card" in out["said"]
    ends(m, "already", mid, *swap, said="Not done either: taking off")
    ends(m, "executed", mid, *swap, add("Dentist", 17, 18))              # Gmail's is no part of that swap
    assert len(family(m, "Dentist")) == len(gmail(m, "Dentist")) == 1
    ends(m, "executed", mid, off("Dentist", cal="family"))               # on its own it's his to ask
    assert not family(m, "Dentist")


def test_a_move_to_the_other_calendar_is_a_swap_too(m):
    mid = turned_down(m, add("Dentist", 15, 16, cal="family"))
    put(m, "own", "Dentist", 9, 10)
    ends(m, "already", mid, off("Dentist"), add("Dentist", 9, 10, cal="family"), said="Not done either: taking off")
    assert len(gmail(m, "Dentist")) == 1


def test_a_swap_whose_new_half_is_gone_since_leaves_the_old_one(m):
    mid = told(m, "dentist is at 4 not 9", add("Dentist", 16, 17))
    next(e for e in m.gmail.events.values() if e.get("summary") == "Dentist")["status"] = "cancelled"     # by hand
    put(m, "own", "Dentist", 9, 10)
    ends(m, "already", mid, off("Dentist"), add("Dentist", 16, 17), said="Not done either: taking off")
    assert gmail(m, "Dentist") == [("11 09", "11 10")]


@pytest.mark.parametrize("cal", ["gmail", "family"])
def test_two_series_never_share_a_day(m, cal):
    """The new one starts before the old one does, and the old one's end comes later."""
    mid = told(m, "swim every Wednesday from the 18th", swims(cal, day=18))
    listed(m, "Swim", 18, 25, 39)
    real = m.gmail.change

    def ended(address, uid, fields, etag=None):                          # Google drops the days past its end
        for e in m.gmail.events.values():
            if "recurrence" in fields and e.get("recurringEventId") == uid and e["start"]["dateTime"] > "2026-12":
                e["status"] = "cancelled"
        return real(address, uid, fields, etag)
    m.gmail.change = ended
    end = {**off("Swim", cal=cal, dates="2026-12-09"), "op": "end_series"}
    new = swims(cal, 19)
    ends(m, "refused", mid, end, new)
    ends(m, "refused", mid, swims(cal, day=18), end, new)                 # the whole of it, built again
    ends(m, "executed", mid, end)
    ends(m, "refused", mid, new)
    ends(m, "refused", mid, swims(cal, day=18), end, new)
    ends(m, "executed", mid, swims(cal, 19, until="2026-11-11"))          # it stops before the old one starts
    assert set(on_day(m, "Swim", 18, cal)) == {17}               # the stand-in lists a first day twice


def test_a_stay_is_not_put_over_a_day_the_series_keeps(m):
    mid = told(m, "swim every Wednesday", swims("family"))
    ends(m, "executed", mid, off("Swim", cal="family", dates="2026-11-18"))
    camp = change("family", "add", "Swim camp", dates="", start="2026-11-20", end="2026-11-25")
    ends(m, "refused", mid, camp)
    ends(m, "executed", mid, {**camp, "end": "2026-11-24"})


def test_a_series_on_other_days_is_not_two_of_one(m):
    mid = told(m, "swim every Wednesday from the 18th", swims("family", day=18))
    ends(m, "executed", mid, {**off("Swim", cal="family", dates="2026-12-09"), "op": "end_series"})
    ends(m, "executed", mid, {**add("Swim", 19, 20, day=12, cal="family"), "op": "add_series", "days": "TH",
                              "until": "2026-12-17"})
    assert [on_day(m, "Swim", d, "family") for d in (18, 19)] == [[17], [19]]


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


# Round 1 review fixes.

def job_of(m, mid):
    return m.ledger.db.execute("SELECT id FROM jobs WHERE message_id=?", (int(mid),)).fetchone()[0]


def corrections_made(m):
    return len(m.ledger.db.execute("SELECT 1 FROM jobs WHERE message_id<0").fetchall())


def test_two_close_handovers_of_one_correction_run_it_once(m, monkeypatch):
    from harness import corrections
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    fix, real, inner = {"changes": [dict(move("PT", 15, 16), every="", kind="")]}, corrections.judge, []

    def judging(*a, **kw):                                   # the second arrives while the first is judged
        if not inner:
            inner.append(m.c._change_again(job_of(m, mid), json.loads(json.dumps(fix))))
        return real(*a, **kw)
    monkeypatch.setattr(corrections, "judge", judging)
    assert m.c._change_again(job_of(m, mid), fix) is None
    assert inner[0] and inner[0][0] == "busy" and corrections_made(m) == 1


@pytest.mark.parametrize("table, column, value", [("calendar_changes", "undo_state", "requested"),
                                                  ("jobs", "state", "approved")])
def test_an_undo_or_a_card_starting_mid_judge_makes_the_correction_busy(m, monkeypatch, table, column, value):
    from harness import corrections
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    real = corrections.judge

    def judging(*a, **kw):
        got = real(*a, **kw)
        m.ledger.db.execute(f"UPDATE {table} SET {column}=?", (value,))
        return got
    monkeypatch.setattr(corrections, "judge", judging)
    m.cc.run_pending = lambda **kw: None
    ends(m, "busy", mid, move("PT", 15, 16), said="began while this was being judged")
    assert corrections_made(m) == 0 and m.gmail_times(PT_ID) == ("11:00", "12:00")


def test_a_late_retry_of_an_earlier_form_changes_nothing(m):
    mid = m.he_says("move the lesson to 3")
    assert hand(m, mid, move("Lesson", 15, 16))["status"] in ("needs_clarification", "no_action", "not a change")
    ends(m, "executed", mid, move("PT", 15, 16))             # run in place: its first form isn't lost
    ends(m, "executed", mid, move("PT", 9, 10))
    now = written(m)
    for late in (move("Lesson", 15, 16), move("PT", 15, 16)):
        ends(m, "already", mid, late)
    assert written(m) == now and corrections_made(m) == 1 and m.gmail_times(PT_ID) == ("09:00", "10:00")


def test_a_form_that_never_ran_is_never_called_done(m):
    mid = m.he_says("move the lesson to 3")
    lost = "didn't go through, and a later one from the same message took its place"
    hand(m, mid, move("Lesson", 15, 16))                      # a question; the next one runs in its place
    ends(m, "executed", mid, move("PT", 15, 16))
    ends(m, "already", mid, move("Lesson", 15, 16), said=lost)
    hand(m, mid, move("Lesson", 9, 10))                       # the same, in a request that is itself a correction
    ends(m, "executed", mid, move("PT", 9, 10))
    now = written(m)
    ends(m, "already", mid, move("Lesson", 9, 10), said=lost)
    ends(m, "already", mid, move("PT", 9, 10), said="(it's done)")
    assert written(m) == now and m.gmail_times(PT_ID) == ("09:00", "10:00")


def test_undo_that_after_a_correction_undoes_the_correction(m, clock):
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    clock.advance(minutes=1)
    ends(m, "executed", mid, move("PT", 15, 16))
    target = m.ledger.db.execute("SELECT id, created_at FROM jobs WHERE message_id<0").fetchone()
    assert target["created_at"] > m.ledger.job(job_of(m, mid))["created_at"]          # its own time
    out = m.undo(mid)                                         # the message has two changes now: asked, never picked
    assert out["status"] == "nothing" and out["said"].count("(--undo ") == 2, out
    assert m.gmail_times(PT_ID) == ("15:00", "16:00")
    assert m.undo("last")["status"] == "undone" and m.gmail_times(PT_ID) == ("11:00", "12:00")


@pytest.mark.parametrize("wrong", ["no end", "bad start"])
def test_a_series_that_cannot_be_placed_is_answered(m, wrong):
    """Beside a series the message ended: its days are counted, never a crash that leaves Cain unanswered."""
    mid = told(m, "swim every Wednesday", swims("family"))
    ends(m, "executed", mid, {**off("Swim", cal="family", dates="2026-11-25"), "op": "end_series"})
    new = {k: v for k, v in swims("family", 19).items() if k != "until"}            # open-ended: to the horizon
    if wrong == "bad start":
        new = {**swims("family", 19), "start": "2026-11-1xT19:00:00-05:00"}
    # Past the handover's own shape check (as a change that got by it would be): judged, never a crash.
    got = m.c._change_again(job_of(m, mid), {"changes": [dict(new, every="", kind="")]})
    assert got is not None and got[0] == "refused", got
    assert corrections_made(m) == 1 and not m.ledger.get_meta(f"job_correcting:{job_of(m, mid)}")


@pytest.mark.parametrize("by_hand", [(13, 14), (16, 18)])
def test_an_add_moved_or_stretched_since_is_no_half_of_a_swap(m, by_hand):
    mid = told(m, "dentist is at 4 not 9", add("Dentist", 16, 17))
    e = next(e for e in m.gmail.events.values() if e.get("summary") == "Dentist")
    e["start"]["dateTime"], e["end"]["dateTime"] = (at(h).isoformat() for h in by_hand)
    put(m, "own", "Dentist", 9, 10)
    ends(m, "already", mid, off("Dentist"), add("Dentist", 16, 17), said="Not done either: taking off")
    assert gmail(m, "Dentist") == [("11 09", "11 10"), tuple(f"11 {h}" for h in by_hand)]


def test_a_day_of_a_series_moved_onto_the_new_ones_day_counts(m):
    mid = told(m, "swim every Wednesday", swims())
    listed(m, "Swim", 11, 18, 25, 32)
    real = m.gmail.change

    def ended(address, uid, fields, etag=None):                          # Google drops the days past its end
        for e in m.gmail.events.values():
            if "recurrence" in fields and e.get("recurringEventId") == uid and e["start"]["dateTime"] > "2026-12":
                e["status"] = "cancelled"
        return real(address, uid, fields, etag)
    m.gmail.change = ended
    ends(m, "executed", mid, {**off("Swim", dates="2026-12-02"), "op": "end_series"})
    day = next(e for e in m.gmail.events.values() if e.get("recurringEventId") and "20261118" in e["id"])
    day["start"]["dateTime"], day["end"]["dateTime"] = at(17, day=19).isoformat(), at(18, day=19).isoformat()
    thursdays = {**swims(h=19, day=12, until="2026-11-26"), "days": "TH"}
    ends(m, "refused", mid, thursdays)                       # the 19th has the Wednesday moved there
    assert on_day(m, "Swim", 19) == [17]
    day["start"]["dateTime"], day["end"]["dateTime"] = at(17, day=18).isoformat(), at(18, day=18).isoformat()
    ends(m, "executed", mid, thursdays)                       # put back: Thursdays are free


def test_a_move_onto_the_slot_of_an_add_beside_it_is_refused(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    ends(m, "refused", mid, {**move("Dentist", 9, 10, day=12), "dates": "2026-11-11"}, add("Dentist", 9, 10, day=12))
    assert gmail(m, "Dentist") == [("11 14", "11 15")]


def test_a_move_to_the_morning_beside_an_add_that_afternoon_goes_through(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    ends(m, "executed", mid, {**move("Dentist", 9, 10, day=17), "dates": "2026-11-11"},     # Tuesday the 17th
         add("Dentist", 15, 16, day=17))
    assert gmail(m, "Dentist") == [("17 09", "17 10"), ("17 15", "17 16")]


def half(title, start, end, day=12, op="add"):
    """A change at times on the half hour: (hour, minute) each."""
    return change("gmail", op, title, dates="" if op == "add" else "2026-11-11",
                  start=at(*start, day=day).isoformat(), end=at(*end, day=day).isoformat() if end else "")


@pytest.mark.parametrize("to, new", [
    (((9, 0), (10, 0)), ((9, 30), (10, 30))),     # over part of it
    (((9, 0), (10, 0)), ((9, 0), (10, 30))),      # the same start, a later end
    (((9, 30), (10, 30)), ((9, 0), (10, 0))),     # over its end
])
def test_a_move_over_part_of_an_add_beside_it_is_refused(m, to, new):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    ends(m, "refused", mid, half("Dentist", *to, op="move"), half("Dentist", *new), said="add a second one")
    assert gmail(m, "Dentist") == [("11 14", "11 15")]


def test_a_move_that_ends_as_the_add_starts_goes_through(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    ends(m, "executed", mid, half("Dentist", (9, 0), (10, 0), day=17, op="move"),
         half("Dentist", (10, 0), (11, 0), day=17))
    assert gmail(m, "Dentist") == [("17 09", "17 10"), ("17 10", "17 11")]


@pytest.mark.parametrize("start, new, left", [
    ((9, 0), ((9, 30), (10, 30)), False),         # its hour from 9 runs over the new one
    ((9, 0), ((10, 0), (11, 0)), True),           # its hour ends as the new one starts
    ((9, 0), ((15, 0), (16, 0)), True),           # the morning, beside one that afternoon
])
def test_a_move_with_only_a_new_start_keeps_its_length_against_the_add(m, start, new, left):
    """A move the checks let through with no end is judged by the length the event has now (an hour)."""
    from harness import corrections
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    changes = [dict(half("Dentist", start, None, op="move"), every="", kind=""),
               dict(half("Dentist", *new), every="", kind="")]
    got = corrections.judge(m.ledger, m.cc, job_of(m, mid), {"changes": changes})
    assert (got.status, len(got.left)) == (("", 2) if left else ("refused", 0)), got


def test_a_removal_not_known_to_have_landed_is_read_by_its_id(m):
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    ends(m, "executed", mid, off("Dentist"))
    row = m.ledger.db.execute("SELECT proposal_id, settle_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    plan = json.loads(row["settle_json"])
    for part in plan["parts"]:
        for step in part.get("steps") or []:
            step["status"] = "unsure"
    m.ledger.db.execute("UPDATE calendar_changes SET settle_json=? WHERE proposal_id=?",
                        (json.dumps(plan), row["proposal_id"]))
    next(e for e in m.gmail.events.values() if e.get("summary") == "Dentist")["status"] = "confirmed"   # it stayed
    ends(m, "refused", mid, add("Dentist", 15, 16), said="add a second one")
    assert gmail(m, "Dentist") == [("11 14", "11 15")]


def test_the_notes_and_the_fence_are_the_running_requests_own(m):
    put(m, "c1", "Checkup", 15, 16)
    put(m, "d1", "Drive there", 14, 15)
    mid = told(m, "my checkup today is cancelled", off("Checkup"))
    ends(m, "executed", mid, off("Checkup"), off("Drive there"), said="Already done from")
    target = m.ledger.db.execute("SELECT id FROM jobs WHERE message_id<0").fetchone()[0]
    assert "Already done from" in (m.ledger.get_meta(f"job_scope_note:{target}") or "")
    assert m.ledger.get_meta(f"job_scope_note:{job_of(m, mid)}") is None
    assert m.ledger.get_meta(f"job_rerun_after:{target}") is not None


def test_a_swap_whose_removal_is_partly_done_is_refused_whole(m):
    put(m, "s1", "Checkup", 9, 10)
    put(m, "s3", "Checkup", 9, 10, day=12)
    mid = told(m, "no checkup today", off("Checkup"))
    ends(m, "refused", mid, off("Checkup", dates="2026-11-11,2026-11-12"), add("Checkup", 16, 17, day=12),
         said="part of one swap")
    assert gmail(m, "Checkup") == [("12 09", "12 10")]


# Round 2 review fixes.

def test_a_part_where_one_step_landed_keeps_the_unsure_removal_unsure(m):
    mid = told(m, "dentist on both days", add("Dentist", 14, 15), add("Dentist", 14, 15, day=12))
    ends(m, "executed", mid, off("Dentist", dates="2026-11-11,2026-11-12"))
    row = m.ledger.db.execute("SELECT proposal_id, settle_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    plan = json.loads(row["settle_json"])
    first, second = plan["parts"][-2:]                       # one part with both: the 11th's removal unsure
    first["steps"][0]["status"] = "unsure"
    first["bound"] += second["bound"]
    first["steps"] += second["steps"]
    plan["parts"].remove(second)
    m.ledger.db.execute("UPDATE calendar_changes SET settle_json=? WHERE proposal_id=?",
                        (json.dumps(plan), row["proposal_id"]))
    e = next(e for e in m.gmail.events.values() if e.get("summary") == "Dentist" and "11T" in e["start"]["dateTime"])
    e["status"] = "confirmed"                                 # it stayed
    ends(m, "refused", mid, add("Dentist", 15, 16), said="add a second one")
    assert gmail(m, "Dentist") == [("11 14", "11 15")]


def test_a_request_from_before_keeps_its_first_form_when_run_again_in_place(m):
    mid = m.he_says("move the lesson to 3")
    assert hand(m, mid, move("Lesson", 15, 16))["status"] in ("needs_clarification", "no_action", "not a change")
    m.ledger.db.execute("DELETE FROM meta WHERE key LIKE 'job_forms:%' OR key LIKE 'job_asked:%'")   # an older ledger
    ends(m, "executed", mid, move("PT", 15, 16))
    now = written(m)
    ends(m, "already", mid, move("Lesson", 15, 16), said="took its place")
    assert written(m) == now and m.gmail_times(PT_ID) == ("15:00", "16:00")


def test_a_correction_taken_stays_taken_when_its_reservation_cannot_be_cleared(m, monkeypatch):
    import sqlite3
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    real, tx = m.c._correct, m.ledger.tx

    def correct(*a):
        got = real(*a)

        def stuck():                                          # the cleanup's write, once
            monkeypatch.setattr(m.ledger, "tx", tx)
            raise sqlite3.OperationalError("database is locked")
        monkeypatch.setattr(m.ledger, "tx", stuck)
        return got
    monkeypatch.setattr(m.c, "_correct", correct)
    ends(m, "executed", mid, move("PT", 15, 16))
    assert corrections_made(m) == 1 and m.gmail_times(PT_ID) == ("15:00", "16:00")


def test_the_same_change_asked_three_times_without_an_answer_is_tried_each_time(m):
    mid = m.he_says("move the lesson to 3")
    for _ in range(3):                                        # each one tried again, never "already taken"
        assert hand(m, mid, move("Lesson", 15, 16))["status"] in ("needs_clarification", "already asked")
    ends(m, "executed", mid, move("PT", 15, 16))
    assert len(m.ledger.db.execute("SELECT 1 FROM jobs").fetchall()) == 1


def test_an_undo_waits_only_for_a_correction_of_its_own_message(m):
    from harness.controller import iso
    one = told(m, "PT is at 11", move("PT", 11, 12))
    other = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    m.ledger.set_meta(f"job_correcting:{job_of(m, one)}", iso(m.ledger.now()))      # one is being judged
    got = m.undo(one)
    assert got["status"] == "busy" and got["said"].startswith("Nothing was undone")
    assert m.gmail_times(PT_ID) == ("11:00", "12:00")
    assert m.undo(other)["status"] == "undone" and not gmail(m, "Dentist")
    m.c.startup()                                            # a restart: nothing is being judged any more
    assert m.ledger.get_meta(f"job_correcting:{job_of(m, one)}") is None


def test_a_late_retry_of_a_form_that_partly_ran_says_part_was_done(m):
    mid = m.he_says("haircut 10 to 11, on both calendars")
    m.icloud.force_status = 403                               # the Family half is refused
    first = (add("Haircut", 10, 11), add("Alex at the barber", 10, 11, cal="family"))
    ends(m, "failed", mid, *first, said="Only part of that went through")
    ends(m, "executed", mid, move("Haircut", 12, 13), add("Alex at the barber", 12, 13, cal="family"))
    now = written(m)
    ends(m, "already", mid, *first, said="Part of that change was done before a later change")
    assert written(m) == now and gmail(m, "Haircut") == [("11 12", "11 13")]


# Pull request 389, round 1 review fixes.

def test_a_move_against_a_new_series_checks_every_day_of_it(m):
    """Monday the 16th: a weekly series from there, and the lesson moved over its second day."""
    mid = told(m, "lesson every Monday at 10", add("Lesson", 10, 11, day=16))
    mondays = {**add("Lesson", 10, 11, day=16), "op": "add_series", "days": "MO", "until": "2026-12-14"}
    ends(m, "refused", mid, {**half("Lesson", (10, 30), (11, 30), day=23, op="move"), "dates": "2026-11-16"},
         mondays, said="add a second one")
    assert gmail(m, "Lesson") == [("16 10", "16 11")]


def test_asking_for_both_never_skips_the_overlap_check(m):
    mid = told(m, "dentist at 9", add("Dentist", 9, 10))
    ends(m, "refused", mid, add("Dentist", 9, 10), half("Dentist", (10, 30), (11, 30), day=11, op="move"),
         add("Dentist", 10, 11), said="add a second one")
    assert gmail(m, "Dentist") == [("11 09", "11 10")]


def test_an_add_moved_since_by_the_message_is_never_called_done(m):
    mid = told(m, "dentist on Monday", add("Dentist", 9, 10, day=16))
    ends(m, "executed", mid, {**move("Dentist", 9, 10, day=17), "dates": "2026-11-16"})
    out = ends(m, "executed", mid, add("Dentist", 9, 10, day=16), add("Vet", 17, 18), said="moved since")
    assert "Already done" not in out["said"], out
    assert gmail(m, "Dentist") == [("17 09", "17 10")] and gmail(m, "Vet") == [("11 17", "11 18")]
    ends(m, "already", mid, add("Dentist", 9, 10, day=16))                 # alone, a late retry of its first form


def test_a_move_without_dates_is_judged_not_a_crash(m):
    from harness import corrections
    mid = told(m, "dentist this afternoon", add("Dentist", 14, 15))
    bare = {k: v for k, v in half("Dentist", (9, 0), (10, 0), day=17, op="move").items() if k != "dates"}
    changes = [dict(bare, every="", kind=""),
               dict(add("Dentist", 15, 16, day=17), every="", kind="")]
    got = corrections.judge(m.ledger, m.cc, job_of(m, mid), {"changes": changes})
    assert got.status in ("", "refused") and "isn't one I can place" not in got.words, got


@pytest.mark.parametrize("first, to, new", [
    (change("gmail", "add", "Trip", dates="", start="2026-11-12", end="2026-11-12"), at(9, day=13).isoformat(),
     add("Trip", 9, 10, day=13)),                                       # all day, moved to a time with no end
    (add("Trip", 14, 15), "2026-11-13", change("gmail", "add", "Trip", dates="", start="2026-11-13",
                                                end="2026-11-13")),      # timed, moved to all day
])
def test_a_move_between_all_day_and_timed_without_an_end_is_refused_in_words(m, first, to, new):
    from harness import corrections
    mid = told(m, "the trip", first)
    day = first["start"][:10]
    changes = [dict(change("gmail", "move", "Trip", dates=day, start=to, end=""), every="", kind=""),
               dict(new, every="", kind="")]
    got = corrections.judge(m.ledger, m.cc, job_of(m, mid), {"changes": changes})
    assert got.status == "refused" and "all day" in got.words, got


class _Said:
    def __init__(self, undo):
        self.undo, self.result = undo, None

    def finish(self, status, said):
        self.result = (status, said)


def test_an_undo_waits_for_a_correction_taken_but_not_yet_run(m):
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    assert m.c._change_again(job_of(m, mid), {"changes": [dict(move("PT", 15, 16), every="", kind="")]}) is None
    h = _Said("last")
    m.c._undo_handover(h, Asked(id=m.he_says("undo that")))
    assert h.result[0] == "busy" and h.result[1].startswith("Nothing was undone"), h.result
    assert m.gmail_times(PT_ID) == ("11:00", "12:00")


@pytest.mark.parametrize("value", ["not a time", "2026-11-11T12:00:00+00:00"])
def test_a_reservation_unreadable_or_past_its_window_is_cleared(m, value):
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    key = f"job_correcting:{job_of(m, mid)}"
    m.ledger.set_meta(key, value)
    assert m.c._correcting_now(job_of(m, mid)) is False and m.ledger.get_meta(key) is None
    m.ledger.set_meta(key, value)
    ends(m, "executed", mid, move("PT", 15, 16))
    assert m.ledger.get_meta(key) is None and m.gmail_times(PT_ID) == ("15:00", "16:00")


def test_the_lock_for_a_message_is_dropped_after_its_correction(m):
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    ends(m, "executed", mid, move("PT", 15, 16))
    ends(m, "already", mid, move("PT", 15, 16))
    assert m.c._correcting == {}


# What counts as made already: a move that has run is checked like one still to run, and an event is judged by where
# it stands now, his own change to it included, never only by what the request says of it.

def dragged(m, title, start, end, uid=""):
    """He moves it by hand in Google."""
    e = next(e for e in m.gmail.events.values() if e.get("summary", "").startswith(title) and uid in e["id"])
    e["start"]["dateTime"], e["end"]["dateTime"] = start.isoformat(), end.isoformat()


@pytest.mark.parametrize("again", [True, False])          # with the first add said again, or without it
def test_a_move_done_already_over_the_new_ones_time_is_refused(m, again):
    mid = told(m, "dentist at 9", add("Dentist", 9, 10))
    there = half("Dentist", (10, 30), (11, 30), day=11, op="move")
    ends(m, "executed", mid, there)
    now = written(m)
    ends(m, "refused", mid, *([add("Dentist", 9, 10)] if again else []), there, add("Dentist", 10, 11),
         said="add a second one")
    assert written(m) == now
    ends(m, "executed", mid, there, add("Dentist", 15, 16), said="Already done from that message")   # clear of it
    assert gmail(m, "Dentist") == [("11 10", "11 11"), ("11 15", "11 16")]


def test_a_stay_moved_already_is_not_added_over(m):
    stay = change("gmail", "add", "Coast stay", dates="", start="2026-11-15", end="2026-11-17")
    mid = told(m, "the coast stay is booked", stay)
    later = {**stay, "op": "move", "dates": "2026-11-15", "start": "2026-11-18", "end": "2026-11-20"}
    ends(m, "executed", mid, later)
    ends(m, "refused", mid, later, {**stay, "start": "2026-11-20", "end": "2026-11-21"}, said="add a second one")
    assert gmail(m, "Coast stay") == [("2026-11-18", "2026-11-21")]
    ends(m, "executed", mid, later, {**stay, "start": "2026-11-21", "end": "2026-11-22"})        # the day after


@pytest.mark.parametrize("cal", ["gmail", "family"])
def test_a_series_day_moved_already_is_not_added_over(m, cal):
    mid = told(m, "swim every Wednesday", swims(cal))
    listed(m, "Swim", 18)
    there = {**move("Swim", 17, 18, day=19, cal=cal), "dates": "2026-11-18"}
    ends(m, "executed", mid, there)
    over = {**half("Swim", (17, 30), (18, 30), day=19), "calendar": cal}
    ends(m, "refused", mid, swims(cal), there, over, said="add a second one")
    ends(m, "refused", mid, swims(cal), over, said="add a second one")          # the move left unsaid
    assert on_day(m, "Swim", 19, cal) == [17]
    ends(m, "executed", mid, swims(cal), there, add("Swim", 19, 20, day=19, cal=cal))            # clear of it


def test_an_add_he_moved_by_hand_is_not_added_over(m):
    mid = told(m, "dentist at 9", add("Dentist", 9, 10))
    dragged(m, "Dentist", at(10, 30), at(11, 30))
    now = written(m)
    ends(m, "refused", mid, add("Dentist", 9, 10), add("Dentist", 10, 11), said="add a second one")
    assert written(m) == now
    ends(m, "executed", mid, add("Dentist", 9, 10), add("Dentist", 15, 16), said="moved since")     # clear of it


def test_an_overlap_he_asks_for_himself_still_goes_through(m):
    mid = told(m, "dentist at 9", add("Dentist", 9, 10))
    ends(m, "executed", mid, add("Dentist", 9, 10), half("Dentist", (9, 30), (10, 30), day=11))
    assert gmail(m, "Dentist") == [("11 09", "11 10")] * 2             # at 9:00 and at 9:30


def test_a_series_he_changed_by_hand_is_not_added_over(m):
    mid = told(m, "swim every Wednesday", swims())
    listed(m, "Swim", 18, 25)
    dragged(m, "Swim", at(19, day=18), at(20, day=18), uid="1118T")
    ends(m, "refused", mid, swims(), add("Swim", 19, 20, day=18), said="add a second one")
    ends(m, "executed", mid, swims(), add("Swim", 19, 20, day=25))                # that day still ends at 6
    assert on_day(m, "Swim", 18) == [19] and on_day(m, "Swim", 25) == [17, 19]


@pytest.mark.parametrize("cal", ["gmail", "family"])      # said of either calendar: it's one event and its copy
def test_a_move_he_changed_by_hand_since_is_never_called_done(m, cal):
    mid = told(m, "PT is at 11", move("PT", 11, 12, cal=cal))
    dragged(m, "PT", at(14), at(15))
    out = ends(m, "executed", mid, move("PT", 11, 12, cal=cal), add("Vet", 17, 18),
               said="That message moved it before, and it was moved since")
    assert "Already done" not in out["said"], out
    assert m.gmail_times(PT_ID) == ("14:00", "15:00") and gmail(m, "Vet") == [("11 17", "11 18")]    # his own stays
    ends(m, "refused", mid, move("PT", 11, 12, cal=cal), add("PT", 11, 12, cal=cal))       # as before the move ran


def test_a_moved_event_he_deleted_is_said_to_be_off_though_its_copy_is_there(m):
    mid = told(m, "PT is at 11", move("PT", 11, 12))
    m.gmail.events[PT_ID]["status"] = "cancelled"
    assert family(m, "")                                    # the copy, until the sync takes it off
    ends(m, "executed", mid, move("PT", 11, 12), add("Vet", 17, 18), said="moved it before, and it was taken off since")


@pytest.mark.parametrize("title, added, again, start", [
    ("Swim", "Swim", False, (17, 30)), ("Swim", "Swim", True, (17, 0)),
    ("Swim lesson", "Swim", False, (17, 30)), ("Swim", "Swim lesson", False, (17, 30))])
def test_a_move_onto_what_the_message_put_there_is_refused(m, title, added, again, start):
    """The first change added it; the one he meant was a move of the event he has."""
    put(m, "s1", title, 15, 16)
    first = half(added, (17, 30), (18, 30))
    mid = told(m, "swim is tomorrow at 5:30 now", first)
    now = written(m)
    onto = half(title, start, (start[0] + 1, start[1]), op="move")
    ends(m, "refused", mid, *([first] if again else []), onto, said="move another one onto it")
    assert written(m) == now
    ends(m, "executed", mid, off(added, dates="2026-11-12"), onto)              # the added one goes, as the words say
    assert [x for t in {title, added} for x in gmail(m, t)] == [("12 17", "12 18")]


def test_a_move_onto_a_day_of_the_series_the_message_added_is_refused(m):
    put(m, "s1", "Swim", 15, 16)
    mid = told(m, "swim is Wednesdays at 5 from the 18th", swims(day=18))
    listed(m, "Swim", 18, 25)
    ends(m, "refused", mid, {**move("Swim", 17, 18, day=25)}, said="move another one onto it")
    ends(m, "executed", mid, {**move("Swim", 19, 20, day=25)})                   # beside it that evening


def test_two_of_his_moved_to_one_time_both_go(m):
    """"Both swims go to Friday at 5": the first was moved there by the message, not added by mistake."""
    put(m, "s1", "Swim", 15, 16)
    put(m, "s2", "Swim", 9, 10, day=12)
    one = move("Swim", 17, 18, day=13)
    mid = told(m, "both swims go to Friday at 5", one)
    ends(m, "executed", mid, one, {**one, "dates": "2026-11-12"}, said="Already done from that message")
    assert gmail(m, "Swim") == [("13 17", "13 18")] * 2


def test_a_move_onto_an_added_one_with_another_name_goes_through(m):
    put(m, "b1", "Doctor - Ben", 15, 16)
    mid = told(m, "Ava sees the doctor Friday at 3, and so does Ben now", add("Doctor - Ava", 15, 16, day=13))
    ends(m, "executed", mid, move("Doctor", 15, 16, day=13))                    # said short: today it is only Ben's
    assert gmail(m, "Doctor - Ava") == gmail(m, "Doctor - Ben") == [("13 15", "13 16")]


def test_two_children_with_one_event_name_are_refused_in_words_and_go_from_a_new_message(m):
    """The same name on both can't be told from an add made by mistake: nothing is done, and the words say how."""
    put(m, "b1", "Checkup", 9, 10)
    mid = told(m, "Ava's checkup is Friday at 3, and Ben's goes there too", add("Checkup", 15, 16, day=13))
    now = written(m)
    both = move("Checkup", 15, 16, day=13)
    ends(m, "refused", mid, both, said="If he wants both there, that takes a new message from him")
    assert written(m) == now
    ends(m, "executed", m.he_says("yes, both checkups Friday at 3"), both)
    assert gmail(m, "Checkup") == [("13 15", "13 16")] * 2


def test_a_move_by_the_day_it_was_on_before_is_asked_not_called_a_second_one(m):
    put(m, "s1", "Swim", 15, 16)
    mid = told(m, "swim is tomorrow at 5", half("Swim", (17, 0), (18, 0), op="move"))
    ends(m, "needs_clarification", mid, half("Swim", (17, 30), (18, 30), op="move"), said="can't find Swim today")
    put(m, "s2", "Swim", 15, 16)
    mid = told(m, "swim is today at 5:30", half("Swim", (17, 30), (18, 30), day=11))
    ends(m, "needs_clarification", mid, move("Swim", 17, 18), said="Which one?")                 # two that day


def test_an_add_he_moved_to_the_day_taken_off_is_never_called_the_one_asked_for(m):
    mid = told(m, "dentist is tomorrow", add("Dentist", 9, 10, day=12))
    dragged(m, "Dentist", at(9), at(10))
    out = ends(m, "already", mid, off("Dentist"), add("Dentist", 9, 10, day=12), said="other half of that swap")
    assert "the one this asks for" not in out["said"] and gmail(m, "Dentist") == [("11 09", "11 10")], out


@pytest.mark.parametrize("title", ["Busy (family)", "Dentist"])
def test_the_syncs_own_block_is_not_another_of_his_by_that_name(m, title):
    """An add done first, then the whole swap: the block a Family event has on Gmail that day changes nothing."""
    mid = told(m, "dentist is at 4 not 9, and no errand", add("Dentist", 16, 17))
    put(m, "x1", "Errand", 13, 14)
    put(m, "hs1", title, 10, 11)
    m.gmail.events["hs1"]["extendedProperties"] = {"private": {"harness": "onesync", "sync_key": "attend|family|x|"}}
    ends(m, "executed", mid, off("Dentist"), add("Dentist", 16, 17), off("Errand"), said="is the one this asks for")
    assert ("11 16", "11 17") in gmail(m, "Dentist") and not gmail(m, "Errand")

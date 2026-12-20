"""Harness 0.28.8: a copy he asked for on Family follows its event, and a later handover finishes a change.

His event moved on his Gmail calendar and its copy on Family stayed where it was: the copy was one he had asked this
App to add (the copiers only copy the kinds of appointment they know), and nothing tied the two. Then the handover
that would have finished it, on the same message, was answered "already taken". Here, through Cain's handover and
against fake calendars: the copy moves and goes with its event, only by a stored link or his copy's very title at the
very times; a repeat finishes only what the first run left, from its record, and nothing is written twice; a change
he undid or changed since is never made again; and the one sync is told to read again at once so the blocks it keeps
(copies, drive time) follow on the same turn. All names invented.
"""
import re
from datetime import datetime, timezone

import pytest

from harness import ics_edit
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (GMAIL, NY, PT_ID, TZ, Morning, at, change,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)

pytestmark = pytest.mark.cain_builds

EVENT, TITLE, COPY = "eventa1", "Event A", "Alex - Event A"
COPY_UID = "hm-" + "ab" * 16                      # calendar_change._uid's form for an add he asked for on Family
MOVE = change("gmail", "move", "Event A", start=at(16).isoformat(), end=at(17, 30).isoformat())


@pytest.fixture
def m(ledger, tmp_path, clock):
    m = Morning(ledger, tmp_path, clock)
    m.cc.name = lambda: "Alex"
    return m


def on_gmail(m, start=at(14), end=at(15), uid=EVENT, title=TITLE):
    m.gmail.events[uid] = {"id": uid, "iCalUID": f"{uid}@google.com", "etag": '"1"', "status": "confirmed",
                           "summary": title, "organizer": {"email": GMAIL, "self": True},
                           "start": {"dateTime": start.isoformat(), "timeZone": TZ},
                           "end": {"dateTime": end.isoformat(), "timeZone": TZ}}


def on_family(m, start=at(14), end=at(15), uid=COPY_UID, title=COPY):
    """As calendar_change._family_add writes an event he asked for on Family."""
    m.icloud.seed(FAMILY_PATH + uid + ".ics", ics_edit.build(uid, title, start, end, "", "", TZ, m.clock()))


def family_times(m, uid=COPY_UID):
    ics = m.icloud.events[FAMILY_PATH + uid + ".ics"][1]
    return tuple(datetime.strptime(re.search(rf"{line}:(\S+)", ics).group(1), "%Y%m%dT%H%M%SZ")
                 .replace(tzinfo=timezone.utc).astimezone(NY).strftime("%H:%M") for line in ("DTSTART", "DTEND"))


def built(*changes):
    return {"changes": [dict(c, every="", kind="") for c in changes]}


def hand(m, mid, *changes):
    return m.handover(paired=OWNER, message=mid, change=built(*changes))


def writes(m):
    return len(m.gmail.log), len([x for x in m.icloud.log if x[0] in ("PUT", "DELETE")])


# -- 1. the copy he asked for on Family follows its event ---------------------------------------------------------

def test_a_move_takes_the_copy_he_asked_for_on_family_with_it(m):
    on_gmail(m)
    on_family(m)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and out["buttons"] == [], out
    assert m.gmail_times(EVENT) == ("16:00", "17:30")
    assert family_times(m) == ("16:00", "17:30")                       # in the same handover
    assert "Gmail and Family" in out["said"], out                      # read back on both before he hears Done
    nothing_he_shouldnt_see(m, out)


def test_taking_it_off_takes_the_copy_off_too(m):
    on_gmail(m)
    on_family(m)
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert out["status"] == "executed", out
    assert m.gmail.events[EVENT]["status"] == "cancelled"
    assert FAMILY_PATH + COPY_UID + ".ics" not in m.icloud.events


def test_undo_puts_both_back(m):
    on_gmail(m)
    on_family(m)
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert m.undo()["status"] == "undone"
    assert m.gmail_times(EVENT) == ("14:00", "15:00") and family_times(m) == ("14:00", "15:00")


@pytest.mark.parametrize("why, uid, title", [
    ("someone made it by hand, not this App at his ask", "made-by-hand-1", COPY),
    ("it carries someone else's name", COPY_UID, "Robin - Event A"),
    ("its words aren't the event's", COPY_UID, "Alex - Event B")])
def test_a_family_event_that_isnt_surely_its_copy_is_left_alone(m, why, uid, title):
    on_gmail(m)
    on_family(m, uid=uid, title=title)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed", out
    assert m.gmail_times(EVENT) == ("16:00", "17:30")
    assert family_times(m, uid) == ("14:00", "15:00"), why


def test_two_that_could_be_its_copy_are_both_left_alone(m):
    on_gmail(m)
    on_family(m)
    on_family(m, uid="hm-" + "cd" * 16)
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert m.gmail_times(EVENT) == ("16:00", "17:30")
    assert family_times(m) == ("14:00", "15:00") and family_times(m, "hm-" + "cd" * 16) == ("14:00", "15:00")


# A word in common is not the same event: only the same times, or this App's own record of the move, tie the two.

@pytest.mark.parametrize("gmail_title, family_title, asked", [
    ("Event A membership call", "Alex - Event A", "Event A membership call"),
    ("Event A for Sam", "Alex - Event A", "Event A for Sam"),
    ("Event A appointment", "Alex - Appointment", "Event A appointment")])       # a filler word alone
def test_a_family_event_at_another_time_is_never_its_copy(m, gmail_title, family_title, asked):
    on_gmail(m, at(10), at(11), title=gmail_title)
    on_family(m, at(18), at(19), title=family_title)
    out = hand(m, m.he_says(f"{asked} is cancelled"), change("gmail", "remove", asked))
    assert out["status"] == "executed" and m.gmail.events[EVENT]["status"] == "cancelled", out
    assert family_times(m) == ("18:00", "19:00")                       # his own Family event: still there
    m.gmail.events[EVENT]["status"] = "confirmed"
    moved = change("gmail", "move", asked, start=at(11).isoformat(), end=at(12).isoformat())
    out = hand(m, m.he_says(f"move {asked} to 11"), moved)
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("11:00", "12:00"), out
    assert family_times(m) == ("18:00", "19:00")


def test_a_copy_at_other_times_with_no_record_of_a_move_is_left_alone(m):
    on_gmail(m, at(16), at(17, 30))                                    # nothing of this App's moved it there
    on_family(m, at(15, 30), at(16, 30))
    before = writes(m)
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert family_times(m) == ("15:30", "16:30") and writes(m) == before


def test_a_series_on_family_is_never_its_copy(m):
    on_gmail(m)
    m.icloud.seed(FAMILY_PATH + COPY_UID + ".ics",
                  ics_edit.build(COPY_UID, COPY, at(14), at(15), "", "FREQ=WEEKLY", TZ, m.clock()))
    before = len([x for x in m.icloud.log if x[0] in ("PUT", "DELETE")])
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("16:00", "17:30"), out
    assert len([x for x in m.icloud.log if x[0] in ("PUT", "DELETE")]) == before


def test_a_change_he_names_on_family_touches_only_the_family_event(m):
    on_gmail(m)
    on_family(m)
    out = hand(m, m.he_says("take Alex - Event A off the Family calendar"), change("family", "remove", "Event A"))
    assert out["status"] == "executed", out
    assert FAMILY_PATH + COPY_UID + ".ics" not in m.icloud.events
    assert m.gmail.events[EVENT]["status"] == "confirmed" and m.gmail.log == []


def test_taking_both_off_and_undo_puts_both_back(m):
    on_gmail(m)
    on_family(m)
    hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert m.undo()["status"] == "undone"
    assert m.gmail.events[EVENT]["status"] == "confirmed" and family_times(m) == ("14:00", "15:00")


def test_the_copy_he_asked_for_goes_with_no_copiers_record_to_keep(m):
    on_gmail(m)
    on_family(m)
    parts, _ = m.cc._plan_all(built(change("gmail", "remove", "Event A")), "preview")
    steps = [s for part in parts for s in part.steps if s.what == "the Family copy"]
    assert len(steps) == 1 and steps[0].rows == []                     # no family_copies row is its own


# -- 2. a copy left behind is finished, and nothing is written twice ----------------------------------------------

def test_a_second_handover_on_the_same_message_finishes_what_the_first_left(m):
    on_gmail(m)
    on_family(m)
    mid = m.he_says("move Event A to 4, an hour and a half")
    m.icloud.force_status = 403                                        # Family refuses the copy's write, once
    first = hand(m, mid, MOVE)
    assert m.gmail_times(EVENT) == ("16:00", "17:30") and family_times(m) == ("14:00", "15:00"), first
    gmail_writes = len(m.gmail.log)
    again = hand(m, mid, MOVE)
    assert again["status"] == "executed", again                        # never "already taken"
    assert family_times(m) == ("16:00", "17:30")
    assert len(m.gmail.log) == gmail_writes                            # the part already done isn't done again
    third = hand(m, mid, MOVE)
    assert third["status"] == "already" and "Nothing more was done" in third["said"], third   # all done
    assert family_times(m) == ("16:00", "17:30") and len(m.gmail.log) == gmail_writes


def test_a_later_handover_on_a_message_already_done_does_what_is_missing(m):
    mid = m.he_says("PT moved to 11:30 today, and add Event B 3 to 4")
    move = change("gmail", "move", "PT", start=at(11, 30).isoformat(), end=at(12, 30).isoformat())
    assert hand(m, mid, move)["status"] == "executed"
    add = change("gmail", "add", "Event B", dates="", start=at(15).isoformat(), end=at(16).isoformat())
    out = hand(m, mid, move, add)
    assert out["status"] == "executed" and "Event B" in out["said"], out
    assert len([e for e in m.gmail.events.values() if e.get("summary") == "Event B"]) == 1
    assert m.gmail_times(PT_ID) == ("11:30", "12:30") and m.copy_times() == ("11:30", "12:30")
    hand(m, mid, move, add)                                            # and once more: still one of each
    assert len([e for e in m.gmail.events.values() if e.get("summary") == "Event B"]) == 1


def test_a_later_handover_waits_out_a_card_of_that_message(m):
    on_gmail(m, at(15), at(16), uid="own1", title="Event B appointment")
    mid = m.he_says("add Event B 3 to 4 today")
    add = change("gmail", "add", "Event B", dates="", start=at(15).isoformat(), end=at(16).isoformat())
    assert hand(m, mid, add)["status"] == "waiting for his tap"        # an event like it is there: his choice
    out = hand(m, mid, add)
    assert out["status"] == "already" and "Nothing more was done" in out["said"], out


def test_a_removal_already_done_handed_over_again_asks_nothing(m):
    on_gmail(m)
    on_family(m)
    mid = m.he_says("Event A is cancelled")
    assert hand(m, mid, change("gmail", "remove", "Event A"))["status"] == "executed"
    before = writes(m)
    again = hand(m, mid, change("gmail", "remove", "Event A"))
    assert again["status"] == "already" and "Nothing more was done" in again["said"], again   # no "which one?"
    assert writes(m) == before


def test_a_change_he_undid_is_not_made_again_by_a_repeat(m):
    on_gmail(m)
    on_family(m)
    mid = m.he_says("move Event A to 4, an hour and a half")
    hand(m, mid, MOVE)
    assert m.undo()["status"] == "undone"
    again = hand(m, mid, MOVE)
    assert again["status"] == "already", again
    assert m.gmail_times(EVENT) == ("14:00", "15:00") and family_times(m) == ("14:00", "15:00")


def test_a_repeat_waits_while_a_card_of_that_message_is_open_even_with_more_to_do(m):
    on_gmail(m, at(15), at(16), uid="own1", title="Event B appointment")
    mid = m.he_says("PT moved to 11:30 today, add Event B 3 to 4 and Event C 5 to 6")
    move = change("gmail", "move", "PT", start=at(11, 30).isoformat(), end=at(12, 30).isoformat())
    like = change("gmail", "add", "Event B", dates="", start=at(15).isoformat(), end=at(16).isoformat())
    new = change("gmail", "add", "Event C", dates="", start=at(17).isoformat(), end=at(18).isoformat())
    assert hand(m, mid, move)["status"] == "executed"
    assert hand(m, mid, move, like)["status"] == "waiting for his tap"   # an event like it is there: his choice
    out = hand(m, mid, move, like, new)
    assert out["status"] == "already", out
    assert not [e for e in m.gmail.events.values() if e.get("summary") == "Event C"]


CANT_TELL = ("I couldn't read Family just now, so I can't tell whether that message's change is finished. "
             "Nothing moved there, and nothing more was done.")


def test_a_repeat_is_not_called_done_when_family_cant_be_read(m):
    on_gmail(m)
    on_family(m)
    mid = m.he_says("move Event A to 4, an hour and a half")
    hand(m, mid, MOVE)
    m.icloud.down = True
    again = hand(m, mid, MOVE)
    assert again["status"] == "can't tell" and again["said"] == CANT_TELL, again


# -- review round 1: a repeat finishes only what the first run left, from its record --------------------------------

def half_moved(m, mid=None, move=MOVE):
    """The first handover: Gmail moves, Family refuses the copy's write."""
    on_gmail(m)
    on_family(m)
    mid = mid or m.he_says("move Event A to 4, an hour and a half")
    m.icloud.force_status = 403
    first = hand(m, mid, move)
    assert first["status"] == "failed" and family_times(m) == ("14:00", "15:00"), first
    return mid


def by_hand_on_gmail(m, start, end, uid=EVENT):
    m.gmail.events[uid].update(start={"dateTime": start.isoformat(), "timeZone": TZ},
                               end={"dateTime": end.isoformat(), "timeZone": TZ})
    m.gmail._bump(uid)


def jobs(m):
    return m.ledger.db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]


def test_a_repeat_after_he_moved_it_again_moves_nothing_back(m):
    on_gmail(m)
    on_family(m)
    mid = m.he_says("move Event A to 4, an hour and a half")
    assert hand(m, mid, MOVE)["status"] == "executed"
    by_hand_on_gmail(m, at(18), at(19))                                # he moves it again, himself
    on_family(m, at(18), at(19))
    before = writes(m)
    again = hand(m, mid, MOVE)
    assert again["status"] == "already", again
    assert m.gmail_times(EVENT) == ("18:00", "19:00") and family_times(m) == ("18:00", "19:00")
    assert writes(m) == before


def test_a_half_done_move_he_moved_again_is_not_finished(m):
    mid = half_moved(m)
    by_hand_on_gmail(m, at(18), at(19))
    before = writes(m)
    again = hand(m, mid, MOVE)
    assert again["status"] == "already" and "changed since" in again["said"], again
    assert m.gmail_times(EVENT) == ("18:00", "19:00") and family_times(m) == ("14:00", "15:00")
    assert writes(m) == before


def test_a_copy_he_changed_by_hand_since_is_left_alone(m):
    mid = half_moved(m)
    on_family(m, at(15, 30), at(16, 30))                               # he moved the copy himself
    before = writes(m)
    again = hand(m, mid, MOVE)
    assert again["status"] == "already", again
    assert "\u201cAlex - Event A\u201d on Family changed since: it is now at 3:30" in again["said"], again
    assert family_times(m) == ("15:30", "16:30") and writes(m) == before


def test_a_new_event_with_the_same_title_after_a_removal_is_left_alone(m):
    on_gmail(m)
    on_family(m)
    mid = m.he_says("Event A is cancelled")
    assert hand(m, mid, change("gmail", "remove", "Event A"))["status"] == "executed"
    on_gmail(m, uid="eventa2")                                         # a new Event A, made since
    before = writes(m)
    for _ in range(2):                                                 # a repeated removal, twice
        again = hand(m, mid, change("gmail", "remove", "Event A"))
        assert again["status"] == "already", again
    assert m.gmail.events["eventa2"]["status"] == "confirmed" and writes(m) == before


def test_a_half_landed_removal_is_finished_from_its_record_and_undo_puts_both_back(m):
    on_gmail(m)
    on_family(m)
    mid = m.he_says("Event A is cancelled")
    m.icloud.force_status = 403                                        # Family refuses the DELETE, once
    first = hand(m, mid, change("gmail", "remove", "Event A"))
    assert first["status"] == "failed", first
    assert m.gmail.events[EVENT]["status"] == "cancelled" and FAMILY_PATH + COPY_UID + ".ics" in m.icloud.events
    gmail_writes = len(m.gmail.log)
    again = hand(m, mid, change("gmail", "remove", "Event A"))
    assert again["status"] == "executed" and "Finished: " in again["said"], again
    assert FAMILY_PATH + COPY_UID + ".ics" not in m.icloud.events and len(m.gmail.log) == gmail_writes
    assert hand(m, mid, change("gmail", "remove", "Event A"))["status"] == "already"
    assert m.undo()["status"] == "undone"
    assert m.gmail.events[EVENT]["status"] == "confirmed" and family_times(m) == ("14:00", "15:00")


def test_a_change_of_length_alone_is_finished_on_family_only(m):
    longer = change("gmail", "move", "Event A", start=at(14).isoformat(), end=at(15, 30).isoformat())
    mid = half_moved(m, move=longer)
    assert m.gmail_times(EVENT) == ("14:00", "15:30")
    gmail_writes = len(m.gmail.log)
    again = hand(m, mid, longer)
    assert again["status"] == "executed", again
    assert "Finished: Family: Alex - Event A" in again["said"], again
    assert family_times(m) == ("14:00", "15:30") and len(m.gmail.log) == gmail_writes


def test_undo_after_a_finish_puts_back_the_whole_set(m):
    mid = half_moved(m)
    assert hand(m, mid, MOVE)["status"] == "executed"
    assert m.gmail_times(EVENT) == ("16:00", "17:30") and family_times(m) == ("16:00", "17:30")
    assert m.undo()["status"] == "undone"
    assert m.gmail_times(EVENT) == ("14:00", "15:00") and family_times(m) == ("14:00", "15:00")


def test_a_half_done_change_family_cant_read_is_said_and_spawns_nothing(m):
    mid = half_moved(m)
    m.icloud.down = True
    n = jobs(m)
    for _ in range(3):
        again = hand(m, mid, MOVE)
        assert again["status"] == "can't tell" and again["said"] == CANT_TELL, again
    assert jobs(m) == n
    m.icloud.down = False
    assert family_times(m) == ("14:00", "15:00")


def test_a_record_check_that_breaks_is_said_as_cant_tell(m, monkeypatch):
    mid = half_moved(m)

    def broken(*a, **k):
        raise RuntimeError("something unexpected")
    monkeypatch.setattr(m.cc, "_as_left", broken)
    again = hand(m, mid, MOVE)
    assert again["status"] == "can't tell" and "nothing more was done" in again["said"], again


# -- review round 1: a stored link, or his copy's very title at the very times --------------------------------------

def test_someone_elses_appointment_at_the_same_time_is_never_its_copy(m):
    on_gmail(m, title="Dentist for Sam")
    on_family(m, title="Alex - Dentist")                               # not "Alex - Dentist for Sam"
    out = hand(m, m.he_says("move Dentist for Sam to 4"),
               change("gmail", "move", "Dentist for Sam", start=at(16).isoformat(), end=at(17, 30).isoformat()))
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("16:00", "17:30"), out
    assert family_times(m) == ("14:00", "15:00")


def test_a_new_family_event_in_the_slot_the_gmail_event_left_is_never_its_copy(m):
    on_gmail(m)
    assert hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)["status"] == "executed"
    on_family(m)                                                       # added since, where Event A was
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert out["status"] == "executed" and m.gmail.events[EVENT]["status"] == "cancelled", out
    assert family_times(m) == ("14:00", "15:00")


def test_an_event_asked_for_on_both_is_linked_and_its_copy_follows(m):
    mid = m.he_says("add Event C 3 to 4 on my calendar and on Family")
    out = hand(m, mid, change("gmail", "add", "Event C", dates="", start=at(15).isoformat(), end=at(16).isoformat()),
               change("family", "add", "Alex - Event C", dates="", start=at(15).isoformat(), end=at(16).isoformat()))
    assert out["status"] == "executed", out
    [gid] = [k for k, e in m.gmail.events.items() if e.get("summary") == "Event C"]
    links = m.cc._links()
    assert list(links) == [gid] and links[gid].startswith("hm-")
    out = hand(m, m.he_says("move Event C to 5"),
               change("gmail", "move", "Event C", start=at(17).isoformat(), end=at(18).isoformat()))
    assert out["status"] == "executed" and m.gmail_times(gid) == ("17:00", "18:00"), out
    assert family_times(m, links[gid]) == ("17:00", "18:00")


# -- review round 1: a series ----------------------------------------------------------------------------------------

SERIES = "seriesa1"
TODAY = SERIES + "_20261111T190000Z"


def series(m):
    """A weekly series on Gmail, and today's day of it as Google lists it (its own id)."""
    m.gmail.events[SERIES] = {"id": SERIES, "iCalUID": f"{SERIES}@google.com", "etag": '"1"', "status": "confirmed",
                              "summary": TITLE, "organizer": {"email": GMAIL, "self": True},
                              "recurrence": ["RRULE:FREQ=WEEKLY"],
                              "start": {"dateTime": at(14).replace(day=4).isoformat(), "timeZone": TZ},
                              "end": {"dateTime": at(15).replace(day=4).isoformat(), "timeZone": TZ}}
    on_gmail(m, uid=TODAY)
    m.gmail.events[TODAY].update(recurringEventId=SERIES, originalStartTime={"dateTime": at(14).isoformat()})
    on_family(m)


def test_a_copy_linked_to_the_series_never_follows_one_day_of_it(m):
    series(m)
    m.cc._link(SERIES, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4 today"), MOVE)
    assert out["status"] == "executed" and m.gmail_times(TODAY) == ("16:00", "17:30"), out
    assert family_times(m) == ("14:00", "15:00")


def test_a_copy_linked_to_one_day_follows_that_day_only(m):
    series(m)
    m.cc._link(TODAY, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4 today"), MOVE)
    assert out["status"] == "executed" and family_times(m) == ("16:00", "17:30"), out
    assert m.gmail.events[SERIES]["start"]["dateTime"] == at(14).replace(day=4).isoformat()


def test_ending_the_series_never_takes_off_a_copy_of_one_day(m):
    series(m)
    m.cc._link(TODAY, COPY_UID)
    out = hand(m, m.he_says("Event A is no longer on, from now on"),
               dict(change("gmail", "end_series", "Event A"), days=""))
    # The fake lists the day it already listed, so the read back can't confirm it: only what was written is judged.
    assert [x[:2] for x in m.gmail.log] == [("change", SERIES)], out          # the series ends on Gmail
    assert family_times(m) == ("14:00", "15:00")
    assert not [x for x in m.icloud.log if x[0] in ("PUT", "DELETE")]


# -- 3. the one sync follows at once ------------------------------------------------------------------------------

class Sync:
    """The one sync as the controller drives it (sync_engine.SyncEngine): poked, then ticked."""

    def __init__(self):
        self.calls = []

    def poke(self):
        self.calls.append("poke")

    def tick(self):
        self.calls.append("tick")

    def holds_old(self):
        return True


def test_the_one_sync_reads_again_on_the_turn_a_change_lands(m):
    m.c.sync = Sync()
    m.c.tick()
    assert "poke" not in m.c.sync.calls                                # nothing changed: no extra read
    out = hand(m, m.he_says("PT moved to 11:30 today"),
               change("gmail", "move", "PT", start=at(11, 30).isoformat(), end=at(12, 30).isoformat()))
    assert out["status"] == "executed", out
    calls = m.c.sync.calls
    assert "poke" in calls and "tick" in calls[calls.index("poke"):]   # read again, then its blocks follow

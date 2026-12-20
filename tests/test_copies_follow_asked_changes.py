"""Harness 0.28.8: a copy he asked for on Family follows its event, and a later handover finishes a change.

His event moved on his Gmail calendar and its copy on Family stayed where it was: the copy was one he had asked this
App to add (the copiers only copy the kinds of appointment they know), and nothing tied the two. Then the handover
that would have finished it, on the same message, was answered "already taken". Here, through Cain's handover and
against fake calendars: the copy moves and goes with its event, a copy left behind is finished and nothing is written
twice, a later handover on a message already done runs, and the one sync is told to read again at once so the blocks
it keeps (copies, drive time) follow on the same turn. All names invented.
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

EVENT, TITLE, COPY = "eventa1", "Event A with Sam", "Alex - Event A"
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


# -- 2. a copy left behind is finished, and nothing is written twice ----------------------------------------------

def test_a_copy_left_behind_is_finished_and_the_event_isnt_written_again(m):
    on_gmail(m, at(16), at(17, 30))                                    # the event is where he asked already
    on_family(m, at(15, 30), at(16, 30))                               # its copy never followed
    before = writes(m)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed", out
    assert family_times(m) == ("16:00", "17:30")
    after = writes(m)
    assert after[0] == before[0] and after[1] == before[1] + 1         # one write, to Family; none to Gmail


def test_a_copy_at_the_right_start_but_the_old_length_is_finished(m):
    on_gmail(m, at(16), at(17, 30))
    on_family(m, at(16), at(17))
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert family_times(m) == ("16:00", "17:30")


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

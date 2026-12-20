"""Harness 0.28.8, review round 1: the drive blocks of a copy he asked for follow a change he asks for.

With the real sync (its readers, classes from stored judgments, the real planner and writers, as in
test_sync_asked_for_adds.py) against fake Google and iCloud: his event on Gmail and the copy of it he asked for on
Family, with its drives. The change he asks for is planned and written by calendar_change's own steps; then the sync
reads again. Moved, the drives move with it; taken off, they go. No network. All names and addresses are invented."""
import copy
from datetime import datetime

from harness.calendar_change import CalendarChange
from fake_google_sync import ADDRESS
from test_sync_asked_for_adds import HALL, asked, blocks, wire
from test_sync_engine import TOMORROW, TZ, activate, at, settle, timed, w  # noqa: F401

GID = "cm" + "c3" * 16
UID = "hm-" + "a1" * 16


class Google:
    """The real Google client over the fake (reads and writes by id), and a day's listing from the fake's own
    events: the fake answers listings only as the sync's reader asks for them (by sync token)."""

    def __init__(self, w):
        self.w = w

    def __getattr__(self, name):
        return getattr(self.w.gc, name)

    def events_between(self, address, start, end, fresh=False):
        return [copy.deepcopy(e) for e in self.w.g.events.values() if e.get("status") != "cancelled"
                and (e.get("start") or {}).get("dateTime")
                and start <= datetime.fromisoformat(e["start"]["dateTime"]) < end]


def asks(w, *changes) -> None:
    """A change he asked for, planned on a fresh read of both calendars and written by its own steps."""
    cc = CalendarChange(w.ledger, w.cc, Google(w), enabled=lambda: True, address=lambda: ADDRESS, tz=TZ,
                        name=lambda: w.opt["name"])
    parts, _ = cc._plan_all({"changes": [dict(c, days="", until="", location="", every="", kind="")
                                         for c in changes]}, "drive-test")
    for part in parts:
        for step in part.steps:
            step.run()


def drives(w) -> list:
    return [b for b in blocks(w) if b[0].startswith("Busy (drive")]


def test_the_drive_blocks_of_a_moved_and_a_removed_copy_follow(w):
    wire(w)
    six, seven = at(TOMORROW, 18), at(TOMORROW, 19)
    path = asked(w, UID, f"{w.opt['name']} - Recital", six, seven, HALL)
    w.g.put(timed(GID, "Recital", six, seven, location=HALL))
    activate(w)
    assert drives(w) == [("Busy (drive there)", at(TOMORROW, 17, 45), six),
                         ("Busy (drive back)", seven, at(TOMORROW, 19, 15))]
    day = TOMORROW.isoformat()
    before = w.ic.events[path][1]
    asks(w, {"calendar": "gmail", "op": "move", "title": "Recital", "dates": day,
             "start": at(TOMORROW, 20).isoformat(), "end": at(TOMORROW, 21).isoformat()})
    settle(w, 5)
    assert drives(w) == [("Busy (drive there)", at(TOMORROW, 19, 45), at(TOMORROW, 20)),
                         ("Busy (drive back)", at(TOMORROW, 21), at(TOMORROW, 21, 15))]   # none left at 6
    assert "Recital" in w.ic.events[path][1] and w.ic.events[path][1] != before            # the copy moved too
    asks(w, {"calendar": "gmail", "op": "remove", "title": "Recital", "dates": day, "start": "", "end": ""})
    settle(w, 5)
    assert drives(w) == [] and path not in w.ic.events             # the copy went with it, and its drives

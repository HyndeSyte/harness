"""Harness 0.28.9: a copy he asked for on Family follows a move or removal he asks for on Gmail.

His event moved on his Gmail calendar and its copy on Family stayed where it was: the copy was one he had asked this
App to add (the copiers only copy the kinds of appointment they know), and nothing tied the two. Here, through Cain's
handover and against fake calendars: the copy moves and goes with its event only when it is tied to it (a link,
one to one, stored when the two moved together, or his copy's very title) and is at the event's very start and end,
or this App's own open change moved the event from the copy's times; never a series; never when more than one pairing
could be made (and that is said); and only while Family still has that very event. All names invented.
"""
import json
import re
from datetime import datetime, timezone

import pytest

from harness import caldav, ics_edit
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (GMAIL, NY, PT_ID, TZ, Morning, at, change, later,  # noqa: F401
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


def on_fam(m):
    """Writes to Family so far."""
    return len([x for x in m.icloud.log if x[0] in ("PUT", "DELETE")])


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
    assert m.cc._links() == ({EVENT: COPY_UID}, set())                 # moved together: linked from now on
    assert m.undo()["status"] == "undone"
    assert m.gmail_times(EVENT) == ("14:00", "15:00") and family_times(m) == ("14:00", "15:00")


def test_taking_it_off_takes_the_copy_off_too(m):
    on_gmail(m)
    on_family(m)
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert out["status"] == "executed", out
    assert m.gmail.events[EVENT]["status"] == "cancelled"
    assert FAMILY_PATH + COPY_UID + ".ics" not in m.icloud.events
    assert m.undo()["status"] == "undone"
    assert m.gmail.events[EVENT]["status"] == "confirmed" and family_times(m) == ("14:00", "15:00")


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


def test_a_copy_at_other_times_with_no_record_of_a_move_is_left_alone(m):
    on_gmail(m, at(16), at(17, 30))                                    # nothing of this App's moved it there
    on_family(m, at(15, 30), at(16, 30))
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert family_times(m) == ("15:30", "16:30") and not on_fam(m)


def test_a_series_on_family_is_never_its_copy(m):
    on_gmail(m)
    m.icloud.seed(FAMILY_PATH + COPY_UID + ".ics",
                  ics_edit.build(COPY_UID, COPY, at(14), at(15), "", "FREQ=WEEKLY", TZ, m.clock()))
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("16:00", "17:30") and not on_fam(m), out


def test_a_change_he_names_on_family_touches_only_the_family_event(m):
    on_gmail(m)
    on_family(m)
    out = hand(m, m.he_says("take Alex - Event A off the Family calendar"), change("family", "remove", "Event A"))
    assert out["status"] == "executed", out
    assert FAMILY_PATH + COPY_UID + ".ics" not in m.icloud.events
    assert m.gmail.events[EVENT]["status"] == "confirmed" and m.gmail.log == []


def test_the_copy_he_asked_for_goes_with_no_copiers_record_to_keep(m):
    on_gmail(m)
    on_family(m)
    parts, _ = m.cc._plan_all(built(change("gmail", "remove", "Event A")), "preview")
    steps = [s for part in parts for s in part.steps if s.what == "the Family copy"]
    assert len(steps) == 1 and steps[0].rows == []                     # no family_copies row is its own


def test_a_gmail_move_whose_answer_is_lost_never_writes_the_copy_before_a_read_tells(m):
    on_gmail(m)
    on_family(m)
    m.gmail.change = lambda address, uid, fields, etag: caldav.Outcome("unknown")   # no answer, nothing applied
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert not on_fam(m)
    assert family_times(m) == ("14:00", "15:00")


def test_a_new_family_event_in_the_slot_the_gmail_event_left_is_never_its_copy(m):
    on_gmail(m)
    assert hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)["status"] == "executed"
    on_family(m)                                                       # added since, where Event A was
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert out["status"] == "executed" and m.gmail.events[EVENT]["status"] == "cancelled", out
    assert family_times(m) == ("14:00", "15:00")


def test_links_are_one_to_one_both_ways(m):
    assert m.cc._link(EVENT, COPY_UID) is True
    assert m.cc._link("eventb1", COPY_UID) is False                    # a second Gmail event never takes that UID
    assert m.cc._link(EVENT, "hm-" + "cd" * 16) is False               # nor that event a second UID
    assert m.cc._link(EVENT, COPY_UID) is True
    assert m.cc._links() == ({EVENT: COPY_UID}, set())


def test_a_copy_linked_to_another_gmail_event_never_pairs_by_its_title(m):
    on_gmail(m)
    on_family(m)
    m.cc._link("eventz9", COPY_UID)                                    # its own Gmail event, gone from this day
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("16:00", "17:30"), out
    assert family_times(m) == ("14:00", "15:00")


def test_a_copy_is_written_only_when_the_fetched_resource_is_that_very_event(m, monkeypatch):
    on_gmail(m)
    on_family(m)
    real = m.cc.client.fetch

    def swapped(href, *a, **k):
        out, body = real(href, *a, **k)
        return out, (body or "").replace(f"UID:{COPY_UID}", "UID:someone-elses-event")
    monkeypatch.setattr(m.cc.client, "fetch", swapped)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "failed" and m.gmail_times(EVENT) == ("16:00", "17:30"), out
    assert not on_fam(m) and family_times(m) == ("14:00", "15:00")


# -- a series -------------------------------------------------------------------------------------------------------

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
    assert not on_fam(m)


def test_a_day_of_a_series_with_no_link_never_takes_a_copy_by_its_title(m):
    series(m)                                                          # the copy's title and times fit today's day
    out = hand(m, m.he_says("move Event A to 4 today"), MOVE)
    assert out["status"] == "executed" and m.gmail_times(TODAY) == ("16:00", "17:30"), out
    assert family_times(m) == ("14:00", "15:00")
    assert not on_fam(m)


# -- 0.28.9: held review findings, each closed --------------------------------------------------------------------

def half_moved(m, start=at(16), end=at(17, 30)):
    """His first ask: Gmail moves, Family refuses the copy's write, so the change is left open to undo."""
    on_gmail(m)
    on_family(m)
    m.icloud.force_status = 403
    move = change("gmail", "move", "Event A", start=start.isoformat(), end=end.isoformat())
    out = hand(m, m.he_says("move Event A"), move)
    assert out["status"] == "failed" and m.gmail_times(EVENT) == (f"{start:%H:%M}", f"{end:%H:%M}"), out
    assert family_times(m) == ("14:00", "15:00")
    return move


def test_asking_again_moves_only_a_copy_left_behind_at_its_old_end(m):
    move = half_moved(m, at(14), at(16))                               # a change of length alone
    before = len(m.gmail.log)
    out = hand(m, m.he_says("make Event A 2 to 4 again"), move)
    assert "Already at that time" not in out["said"] and out["status"] == "executed", out
    assert family_times(m) == ("14:00", "16:00")
    assert len(m.gmail.log) == before                                  # Gmail, already there, isn't written again


def test_asking_again_moves_only_a_copy_left_behind_at_its_old_time(m):
    move = half_moved(m)
    before = len(m.gmail.log)
    out = hand(m, m.he_says("move Event A to 4 again"), move)
    assert out["status"] == "executed" and family_times(m) == ("16:00", "17:30"), out
    assert len(m.gmail.log) == before


def test_a_linked_copy_at_other_times_with_no_record_of_a_move_is_left_alone(m):
    on_gmail(m, at(16), at(17, 30))                                    # moved by hand: nothing of this App's did it
    on_family(m)
    m.cc._link(EVENT, COPY_UID)
    out = hand(m, m.he_says("move Event A to 6"),
               change("gmail", "move", "Event A", start=at(18).isoformat(), end=at(19).isoformat()))
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("18:00", "19:00"), out
    assert family_times(m) == ("14:00", "15:00") and not on_fam(m)


def test_a_record_undone_proves_nothing(m):
    move = half_moved(m)
    m.ledger.db.execute("UPDATE calendar_changes SET undo_state='undone'")
    out = hand(m, m.he_says("move Event A to 4 again"), move)
    assert family_times(m) == ("14:00", "15:00"), out


def test_a_link_that_clashes_keeps_its_copy_out_of_pairing_by_title(m):
    on_gmail(m)
    on_family(m)
    for gid in ("eventz9", "eventy8"):                                 # two Gmail events name one UID
        m.ledger.set_meta(m.cc.LINK + gid, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("16:00", "17:30"), out
    assert family_times(m) == ("14:00", "15:00")


def test_two_that_could_be_its_copy_are_left_alone_and_that_is_said(m):
    on_gmail(m)
    on_family(m)
    on_family(m, uid="hm-" + "cd" * 16)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert "couldn't tell which event on Family is the copy" in out["said"], out
    assert family_times(m) == ("14:00", "15:00") and family_times(m, "hm-" + "cd" * 16) == ("14:00", "15:00")


def test_taking_off_a_whole_series_never_takes_a_copy_linked_to_it(m):
    on_gmail(m)
    m.gmail.events[EVENT]["recurrence"] = ["RRULE:FREQ=WEEKLY"]        # the series itself, read on its first day
    on_family(m)
    m.cc._link(EVENT, COPY_UID)
    hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert FAMILY_PATH + COPY_UID + ".ics" in m.icloud.events
    assert not on_fam(m)


# -- 0.28.9, review round 1 -----------------------------------------------------------------------------------------
# 1. Scope: a change that acts on more than one day never takes a copy of one day, and says the copy stays.

LEFT = "was left where it is"


def family_steps(parts):
    return [s for part in parts for s in part.steps if s.what in ("Family", "the Family copy")]


def test_a_removal_of_more_than_one_day_never_takes_a_linked_copy_of_one_day(m):
    series(m)
    m.cc._link(TODAY, COPY_UID)                                        # today's day, linked to its copy
    out = hand(m, m.he_says("Event A is off today and next week"),
               change("gmail", "remove", "Event A", dates="2026-11-11,2026-11-18"))
    assert FAMILY_PATH + COPY_UID + ".ics" in m.icloud.events and not on_fam(m), out
    assert family_times(m) == ("14:00", "15:00")
    assert LEFT in out["said"] or any(LEFT in x for x in m.seen()), out


def test_a_move_that_reaches_past_one_day_never_takes_a_linked_copy_of_one_day(m):
    series(m)
    m.cc._link(TODAY, COPY_UID)
    wide = dict(MOVE, every="1", kind="")                              # a field that reaches past the one day
    parts, said = m.cc._plan(wide, "k1")
    assert not family_steps(parts), [s.label for p in parts for s in p.steps]
    assert any(LEFT in x for x in said), said
    one = dict(MOVE, every="", kind="")                                # the same move for the one day still takes it
    parts, said = m.cc._plan(one, "k2")
    assert len(family_steps(parts)) == 1 and not any(LEFT in x for x in said), said


@pytest.mark.parametrize("op", ["move", "remove"])
def test_a_linked_copy_step_is_refused_for_a_change_to_more_than_one_day(m, op):
    on_gmail(m)
    on_family(m)
    parts, _ = m.cc._plan(dict(MOVE if op == "move" else change("gmail", "remove", "Event A"), every="", kind=""),
                          "k")
    copy = parts[0].found.copies[0]
    assert copy.link == EVENT
    from harness.calendar_change import Refuse
    with pytest.raises(Refuse):
        if op == "move":
            m.cc._copy_move(copy, at(16), at(17, 30), one=False)
        else:
            m.cc._copy_remove(copy, one=False)


# 2. Identity: the copy is written, and counted landed, only while it is the very event the plan found.

def fetch_as(m, monkeypatch, edit, after_write=False):
    """Family's answer to a fetch, edited: before any write (changed between the plan and the run), or only after one
    (what the address holds when it is read back)."""
    real = m.cc.client.fetch

    def fetch(href, *a, **k):
        out, body = real(href, *a, **k)
        return out, (edit(body or "") if not after_write or on_fam(m) else body)
    monkeypatch.setattr(m.cc.client, "fetch", fetch)


def copy_status(m):
    row = m.ledger.db.execute("SELECT settle_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    return next((x.get("status") or "" for p in json.loads(row["settle_json"])["parts"] for x in p["steps"]
                 if x.get("what") == "the Family copy"), "")


def moved_body(m, start, end, uid=COPY_UID, title=COPY):
    return lambda body: ics_edit.build(uid, title, start, end, "", "", TZ, m.clock())


@pytest.mark.parametrize("why", ["renamed", "moved"])
def test_a_copy_renamed_or_moved_since_the_plan_is_left_and_that_is_said(m, monkeypatch, why):
    on_gmail(m)
    on_family(m)
    fetch_as(m, monkeypatch, (lambda b: b.replace(f"SUMMARY:{COPY}", "SUMMARY:Alex - Other")) if why == "renamed"
             else moved_body(m, at(14, 30), at(15, 30)))
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "failed" and not on_fam(m), out
    assert family_times(m) == ("14:00", "15:00")
    assert "changed on Family since" in out["said"], out
    assert m.cc._links() == ({}, set())


@pytest.mark.parametrize("why", ["another title", "another UID"])
def test_the_address_at_the_new_times_holding_another_event_is_never_counted_landed(m, monkeypatch, why):
    on_gmail(m)
    on_family(m)
    fetch_as(m, monkeypatch, (lambda b: b.replace(f"SUMMARY:{COPY}", "SUMMARY:Alex - Other")) if why == "another title"
             else (lambda b: b.replace(f"UID:{COPY_UID}", "UID:someone-elses-event")), after_write=True)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out.get("status") != "executed", out
    for _ in range(3):
        later(m, 2)                                                    # its reads settle it, never as landed
    assert copy_status(m) not in ("", "landed"), copy_status(m)
    assert m.cc._links() == ({}, set())                                # never linked to what it can't confirm


def test_the_family_shows_check_needs_the_copys_own_title(m):
    body = ics_edit.build(COPY_UID, "Alex - Other", at(16), at(17, 30), "", "", TZ, m.clock())
    check = {"kind": "starts", "start": at(16).isoformat(), "end": at(17, 30).isoformat(), "instance": "",
             "uid": COPY_UID}
    assert m.cc._family_shows(check, body)
    assert not m.cc._family_shows({**check, "title": COPY}, body)


def test_a_removal_never_takes_off_another_event_at_the_copys_address(m, monkeypatch):
    on_gmail(m)
    on_family(m)
    fetch_as(m, monkeypatch, lambda b: b.replace(f"UID:{COPY_UID}", "UID:someone-elses-event"))
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert out["status"] == "failed", out
    assert FAMILY_PATH + COPY_UID + ".ics" in m.icloud.events and not on_fam(m)


@pytest.mark.parametrize("why", ["renamed", "moved"])
def test_a_removal_leaves_a_copy_renamed_or_moved_since_the_plan(m, monkeypatch, why):
    on_gmail(m)
    on_family(m)
    fetch_as(m, monkeypatch, (lambda b: b.replace(f"SUMMARY:{COPY}", "SUMMARY:Alex - Other")) if why == "renamed"
             else moved_body(m, at(14, 30), at(15, 30)))
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert out["status"] == "failed" and FAMILY_PATH + COPY_UID + ".ics" in m.icloud.events, out
    assert not on_fam(m)


def test_the_removal_step_runs_on_the_spec_its_plan_filled(m):
    on_gmail(m)
    on_family(m)
    parts, _ = m.cc._plan(dict(change("gmail", "remove", "Event A"), every="", kind=""), "k")
    step = next(s for s in parts[0].steps if s.what == "the Family copy")
    pair = step.spec["pair"]
    assert (pair["uid"], pair["title"]) == (COPY_UID, COPY)
    assert datetime.fromisoformat(pair["start"]) == at(14) and datetime.fromisoformat(pair["end"]) == at(15)
    closure = dict(zip(step.run.__code__.co_freevars, (c.cell_contents for c in step.run.__closure__)))
    assert closure["spec"] is step.spec


# 6. Small ones.

@pytest.mark.parametrize("record", ['{"parts": [5]}', '[1]', '{"parts": [{"steps": [7, {"spec": 3}]}]}'])
def test_a_record_that_cant_be_read_is_skipped_never_raised(m, record):
    on_gmail(m, at(16), at(17, 30))
    on_family(m)                                                       # at other times: the records are looked at
    m.ledger.db.execute("PRAGMA foreign_keys=OFF")                    # a bare record, nothing else of its change
    m.ledger.db.execute("INSERT INTO calendar_changes(proposal_id, job_id, state, undo_state, undo_json, created_at,"
                        " updated_at, settle_json) VALUES('bad', 'bad', 'executed', 'open', '[]', '', '', ?)", (record,))
    out = hand(m, m.he_says("move Event A to 6"),
               change("gmail", "move", "Event A", start=at(18).isoformat(), end=at(19).isoformat()))
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("18:00", "19:00"), out
    assert family_times(m) == ("14:00", "15:00")


# 3. Unfinished moves: a copy an open move of his meant to take along is that event's, wherever that event is now.

TOMORROW = change("gmail", "move", "Event A", start=at(16, day=12).isoformat(), end=at(17, 30, day=12).isoformat())


def half_moved_to_tomorrow(m):
    on_gmail(m)
    on_family(m)
    m.icloud.force_status = 403                                        # Family refuses the copy's move
    out = hand(m, m.he_says("move Event A to 4 tomorrow"), TOMORROW)
    assert out["status"] == "failed" and m.gmail.events[EVENT]["start"]["dateTime"] == at(16, day=12).isoformat(), out
    assert family_times(m) == ("14:00", "15:00")


def test_a_cancellation_in_the_old_slot_never_takes_a_copy_an_unfinished_move_holds(m):
    half_moved_to_tomorrow(m)
    on_gmail(m, uid="eventb2")                                         # another "Event A", where Event A was
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert m.gmail.events["eventb2"]["status"] == "cancelled", out
    assert FAMILY_PATH + COPY_UID + ".ics" in m.icloud.events and family_times(m) == ("14:00", "15:00")
    assert m.gmail.events[EVENT]["status"] == "confirmed"


def test_asking_again_for_a_move_to_another_day_moves_the_copy_left_behind(m):
    half_moved_to_tomorrow(m)
    before = len(m.gmail.log)
    again = dict(TOMORROW, dates="2026-11-12")                         # where Event A is now
    out = hand(m, m.he_says("move Event A to 4 tomorrow again"), again)
    assert out["status"] == "executed" and "Already at that time" not in out["said"], out
    assert family_times(m) == ("16:00", "17:30")
    assert COPY_UID in m.icloud.events[FAMILY_PATH + COPY_UID + ".ics"][1] and "DTSTART:20261112" in \
        m.icloud.events[FAMILY_PATH + COPY_UID + ".ics"][1]
    assert len(m.gmail.log) == before                                  # Gmail, already there, isn't written again
    assert m.cc._links() == ({EVENT: COPY_UID}, set())


def test_a_copy_left_behind_that_changed_since_is_said_to_be_still_behind(m):
    half_moved_to_tomorrow(m)
    on_family(m, at(14, 30), at(15, 30))                               # moved by hand since
    writes = on_fam(m)
    out = hand(m, m.he_says("move Event A to 4 tomorrow again"), dict(TOMORROW, dates="2026-11-12"))
    assert "still behind" in out["said"], out
    assert family_times(m) == ("14:30", "15:30") and on_fam(m) == writes


# 4. Never silent: a copy tied to his event that doesn't follow is said to stay where it is.

def said_left(out, m):
    return LEFT in (out.get("said") or "") or any(LEFT in x for x in m.seen())


def test_a_clashing_link_is_said(m):
    on_gmail(m)
    on_family(m)
    for gid in (EVENT, "eventy8"):                                     # two Gmail events name one UID
        m.ledger.set_meta(m.cc.LINK + gid, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and family_times(m) == ("14:00", "15:00"), out
    assert said_left(out, m) and "clashes" in out["said"], out


def test_a_clashing_link_on_a_copy_titled_as_his_is_said(m):
    on_gmail(m)
    on_family(m)
    for gid in ("eventz9", "eventy8"):
        m.ledger.set_meta(m.cc.LINK + gid, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert family_times(m) == ("14:00", "15:00") and said_left(out, m), out


@pytest.mark.parametrize("tie", ["link", "title"])
def test_a_tied_copy_at_other_times_is_said_to_stay(m, tie):
    on_gmail(m, at(16), at(17, 30))
    on_family(m)
    if tie == "link":
        m.cc._link(EVENT, COPY_UID)
    out = hand(m, m.he_says("move Event A to 6"),
               change("gmail", "move", "Event A", start=at(18).isoformat(), end=at(19).isoformat()))
    assert out["status"] == "executed" and family_times(m) == ("14:00", "15:00"), out
    assert said_left(out, m) and "isn't at your event's times" in out["said"], out


def test_a_removal_says_a_tied_copy_at_other_times_stays(m):
    on_gmail(m, at(16), at(17, 30))
    on_family(m)
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert m.gmail.events[EVENT]["status"] == "cancelled" and family_times(m) == ("14:00", "15:00"), out
    assert said_left(out, m), out


def test_a_copy_held_by_an_unfinished_move_is_said_to_stay(m):
    half_moved_to_tomorrow(m)
    on_gmail(m, uid="eventb2")
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert said_left(out, m) and "didn't finish" in out["said"], out


def test_a_day_of_a_series_with_only_a_title_says_its_copy_stays(m):
    series(m)
    out = hand(m, m.he_says("move Event A to 4 today"), MOVE)
    assert family_times(m) == ("14:00", "15:00") and said_left(out, m), out


def test_a_whole_series_says_its_linked_copy_stays(m):
    on_gmail(m)
    m.gmail.events[EVENT]["recurrence"] = ["RRULE:FREQ=WEEKLY"]
    on_family(m)
    m.cc._link(EVENT, COPY_UID)
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert FAMILY_PATH + COPY_UID + ".ics" in m.icloud.events and said_left(out, m), out


def test_a_copy_that_follows_says_nothing_of_staying(m):
    on_gmail(m)
    on_family(m)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert family_times(m) == ("16:00", "17:30") and not said_left(out, m), out


# 5. An undo of the earlier change, after the copy-only change landed, says the copy stays.

def test_undoing_the_first_move_after_the_copy_was_finished_says_the_copy_stays(m):
    on_gmail(m)
    on_family(m)
    m.icloud.force_status = 403
    first = m.he_says("move Event A to 4, an hour and a half")
    assert hand(m, first, MOVE)["status"] == "failed"
    assert hand(m, m.he_says("move Event A to 4 again"), MOVE)["status"] == "executed"
    assert family_times(m) == ("16:00", "17:30")
    out = m.undo(ref=first)
    assert m.gmail_times(EVENT) == ("14:00", "15:00") and family_times(m) == ("16:00", "17:30")
    assert "stays where it is" in (out.get("said") or "") + " ".join(m.seen()[-1:]), out


def test_undoing_a_partial_move_with_nothing_after_it_says_nothing_of_the_copy(m):
    on_gmail(m)
    on_family(m)
    m.icloud.force_status = 403
    first = m.he_says("move Event A to 4, an hour and a half")
    assert hand(m, first, MOVE)["status"] == "failed"
    out = m.undo(ref=first)
    assert m.gmail_times(EVENT) == ("14:00", "15:00") and family_times(m) == ("14:00", "15:00")
    assert "stays where it is" not in (out.get("said") or "") + " ".join(m.seen()[-1:]), out


def test_a_link_is_kept_beside_an_automatic_copy_that_moved_too(m):
    from test_plain_commands import MOVE_PT, PT_TITLE
    asked = "hm-" + "ef" * 16
    on_family(m, at(12), at(13), uid=asked, title=f"Alex - {PT_TITLE}")   # his own copy of PT, beside Harness's
    out = hand(m, m.he_says("move PT to 11:30"), MOVE_PT)
    assert out["status"] == "executed", out
    assert m.copy_times() == ("11:30", "12:30") and family_times(m, asked) == ("11:30", "12:30")
    assert m.cc._links() == ({PT_ID: asked}, set())


def test_a_link_is_kept_when_a_read_finds_the_copy_landed(m):
    on_gmail(m)
    on_family(m)
    m.icloud.drop_response_next = True                                 # the copy's write lands, its answer is lost
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    for _ in range(3):
        later(m, 2)
    assert family_times(m) == ("16:00", "17:30")
    assert copy_status(m) == "landed"
    assert m.cc._links() == ({EVENT: COPY_UID}, set())


def test_the_built_app_hands_his_name_to_calendar_changes(tmp_path, monkeypatch):
    import json as _json
    from harness import __main__ as main
    monkeypatch.setattr(main, "serve", lambda *a, **k: None)
    monkeypatch.setattr(main.family, "serve", lambda *a, **k: None)
    (tmp_path / "options.json").write_text(_json.dumps({"family_copy_name": "Alex"}), encoding="utf-8")
    controller, _, _ = main.build(str(tmp_path))
    try:
        assert main.name_from_options(str(tmp_path)) == "Alex"
        assert controller.calendar_change.name() == "Alex"
    finally:
        controller.executor.shutdown(wait=False)
        controller.ledger.db.close()


def test_two_gmail_events_that_fit_one_copy_take_none_and_that_is_said(m):
    on_gmail(m)
    on_gmail(m, uid="eventb2")                                         # another "Event A" at the same times
    on_family(m)
    first, rest, _, _ = m.cc._pool("gmail", [at(14).date()], pair="one")
    mine = [g for g in first if g.calendar == "gmail" and g.title == TITLE]
    assert len(mine) == 2 and all(g.twins and not g.copies for g in mine), mine
    assert any(f.series == COPY_UID and not f.link for f in rest)       # left on its own, linked to neither
    assert all("couldn't tell which event on Family is the copy" in m.cc._pair_notes(g)[0] for g in mine)


# Incomplete recurrence markers: any mark of a day of a series needs a link to that very day.

@pytest.mark.parametrize("mark", [{"originalStartTime": {"dateTime": at(14).isoformat()}},
                                  {"recurringEventId": SERIES}])
def test_a_gmail_event_with_any_mark_of_a_series_day_never_takes_a_copy_by_its_title(m, mark):
    on_gmail(m)
    m.gmail.events[EVENT].update(mark)
    on_family(m)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert m.gmail_times(EVENT) == ("16:00", "17:30") and family_times(m) == ("14:00", "15:00"), out
    assert said_left(out, m), out


def test_a_gmail_id_of_a_series_day_never_takes_a_copy_by_its_title(m):
    on_gmail(m, uid=TODAY)                                             # a day's id, with no other mark
    on_family(m)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert m.gmail_times(TODAY) == ("16:00", "17:30") and family_times(m) == ("14:00", "15:00"), out


def test_a_marked_gmail_day_follows_by_an_exact_link_to_it(m):
    on_gmail(m)
    m.gmail.events[EVENT]["originalStartTime"] = {"dateTime": at(14).isoformat()}
    on_family(m)
    m.cc._link(EVENT, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and family_times(m) == ("16:00", "17:30"), out


@pytest.mark.parametrize("line", ["RDATE:20261118T190000Z", "EXDATE:20261118T190000Z"])
def test_a_family_event_with_any_mark_of_a_series_is_never_its_copy(m, line):
    on_gmail(m)
    on_family(m)
    path = FAMILY_PATH + COPY_UID + ".ics"
    m.icloud.seed(path, m.icloud.events[path][1].replace("END:VEVENT", f"{line}\r\nEND:VEVENT", 1))
    m.cc._link(EVENT, COPY_UID)
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert family_times(m) == ("14:00", "15:00")


# -- Review round 2 -------------------------------------------------------------------------------------------------

# 1. Series marks are read on the event only, never in its time zone's own rules.

def zoned(m, rule=""):
    """The copy as iCloud may keep it: its times in his zone, with that zone spelled out (its daylight-saving RRULEs)."""
    zone = "\r\n".join(ics_edit.vtimezone(TZ, 2026))
    body = ics_edit.build(COPY_UID, COPY, at(14), at(15), "", rule, TZ, m.clock())
    if not rule:
        body = body.replace("PRODID:-//harness//calendar_change//EN", "PRODID:-//harness//calendar_change//EN\r\n"
                            + zone).replace(f"DTSTART:{at(14).astimezone(timezone.utc):%Y%m%dT%H%M%SZ}",
                                            f"DTSTART;TZID={TZ}:{at(14):%Y%m%dT%H%M%S}")
    assert "BEGIN:VTIMEZONE" in body and "RRULE:FREQ=YEARLY" in body
    m.icloud.seed(FAMILY_PATH + COPY_UID + ".ics", body)


def test_a_one_off_copy_whose_time_zone_has_daylight_saving_rules_follows(m):
    on_gmail(m)
    zoned(m)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and "Gmail and Family" in out["said"], out
    body = m.icloud.events[FAMILY_PATH + COPY_UID + ".ics"][1]
    occ = m.cc._occurrences(body, at(0), at(23))
    assert [(o.start, o.end) for o in occ] == [(at(16), at(17, 30))], body
    assert m.cc._links() == ({EVENT: COPY_UID}, set())


def test_a_recurring_copy_with_its_time_zone_still_never_follows(m):
    on_gmail(m)
    zoned(m, rule="FREQ=WEEKLY")
    m.cc._link(EVENT, COPY_UID)
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert not on_fam(m)


# 2. One to one in the rescue: a copy an unfinished move left behind follows only when nothing else could claim it.

OTHER_UID = "hm-" + "cd" * 16
AGAIN = dict(TOMORROW, dates="2026-11-12")


def left_behind(out, m, writes):
    assert "still behind" in out["said"], out
    assert family_times(m) == ("14:00", "15:00") and on_fam(m) == writes


@pytest.mark.parametrize("conflict", ["another event's link names it", "his event's link names another copy",
                                      "a clashing link names it"])
def test_a_copy_left_behind_that_a_link_ties_elsewhere_stays_and_that_is_said(m, conflict):
    half_moved_to_tomorrow(m)
    m.icloud.force_status = None
    if conflict == "another event's link names it":
        m.ledger.set_meta(m.cc.LINK + "eventz9", COPY_UID)
    elif conflict == "his event's link names another copy":
        m.ledger.set_meta(m.cc.LINK + EVENT, OTHER_UID)
    else:
        for gid in (EVENT, "eventy8"):
            m.ledger.set_meta(m.cc.LINK + gid, COPY_UID)
    writes = on_fam(m)
    left_behind(hand(m, m.he_says("move Event A to 4 tomorrow again"), AGAIN), m, writes)


def test_a_copy_left_behind_beside_another_copy_his_event_has_now_stays_and_that_is_said(m):
    half_moved_to_tomorrow(m)
    m.icloud.force_status = None
    on_family(m, at(16, day=12), at(17, 30, day=12), uid=OTHER_UID)   # a second copy, at his event's new times
    writes = on_fam(m)
    out = hand(m, m.he_says("move Event A to 4 tomorrow again"), AGAIN)
    left_behind(out, m, writes)
    assert "more than one event on Family" in out["said"], out


def test_a_copy_left_behind_that_another_unfinished_move_holds_stays(m, monkeypatch):
    half_moved_to_tomorrow(m)
    m.icloud.force_status = None
    real = m.cc._unfinished_moves
    monkeypatch.setattr(m.cc, "_unfinished_moves", lambda: real() + [dict(real()[0], gid="eventz9")])
    writes = on_fam(m)
    left_behind(hand(m, m.he_says("move Event A to 4 tomorrow again"), AGAIN), m, writes)


def test_a_copy_left_behind_that_the_current_read_shows_elsewhere_stays(m):
    half_moved_to_tomorrow(m)
    on_family(m, at(10, day=12), at(11, day=12))                       # moved by hand to his event's new day
    writes = on_fam(m)
    out = hand(m, m.he_says("move Event A to 4 tomorrow again"), AGAIN)
    assert "still behind" in out["said"] and on_fam(m) == writes, out
    assert "DTSTART:20261112T15" in m.icloud.events[FAMILY_PATH + COPY_UID + ".ics"][1]


# 3. The whole saved identity: a copy an unfinished move left behind pairs only as that move saved it.

@pytest.mark.parametrize("since", ["renamed", "moved"])
def test_a_linked_copy_left_behind_that_changed_since_stays_and_that_is_said(m, since):
    m.cc._link(EVENT, COPY_UID)                                        # moved together once before
    half_moved(m)
    if since == "renamed":
        on_family(m, title="Alex - Event A at the pool")
    else:
        on_family(m, at(14), at(15, 30))
    writes = on_fam(m)
    out = hand(m, m.he_says("move Event A to 4 again"), MOVE)
    assert on_fam(m) == writes and said_left(out, m) and "changed on Family since" in out["said"], out
    assert family_times(m) == (("14:00", "15:00") if since == "renamed" else ("14:00", "15:30"))


def test_a_paired_move_keeps_the_copys_title_in_its_stored_check(m):
    on_gmail(m)
    on_family(m)
    parts, _ = m.cc._plan_all(built(MOVE), "preview")                  # as planned, before any run
    step = next(s for p in parts for s in p.steps if s.what == "the Family copy")
    check = dict(zip(step.run.__code__.co_freevars, (c.cell_contents for c in step.run.__closure__)))["check"]
    assert check["title"] == COPY
    m.icloud.drop_response_next = True                                 # unsure: settled later from what was stored
    hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    row = m.ledger.db.execute("SELECT settle_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    rec = next(x for p in json.loads(row["settle_json"])["parts"] for x in p["steps"]
               if x.get("what") == "the Family copy")
    assert rec["entry"]["check"]["title"] == COPY, rec


def test_an_exact_expectation_with_no_end_to_read_is_unverified(m):
    from harness.calendar_change import Found
    e = {"kind": "moved", "calendar": "family", "series": COPY_UID, "instance": "", "title": COPY,
         "start": at(16).isoformat(), "end": at(17, 30).isoformat(), "was": at(14).isoformat(), "exact": True}
    f = Found(COPY_UID, "", COPY, at(16).date(), at(16).date(), False, at(16), None, False, "family", None)
    assert m.cc._shows(e, [f], "Family")
    assert m.cc._shows({k: v for k, v in e.items() if k != "exact"}, [f], "Family") == ""
    assert m.cc._shows(dict(e, end=None), [f], "Family")


# 4. A linked copy that can't be found is said, and so is one an unfinished move left at its old time.

def test_a_linked_copy_moved_by_hand_to_another_day_is_said_to_be_left(m):
    on_gmail(m)
    on_family(m, at(14, day=13), at(15, day=13))                       # out of the read
    m.cc._link(EVENT, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert out["status"] == "executed" and m.gmail_times(EVENT) == ("16:00", "17:30"), out
    assert not on_fam(m) and "couldn't confirm your copy" in out["said"], out


def test_a_removal_says_a_linked_copy_it_cant_find_was_left(m):
    on_gmail(m)
    on_family(m, at(14, day=13), at(15, day=13))
    m.cc._link(EVENT, COPY_UID)
    out = hand(m, m.he_says("Event A is cancelled"), change("gmail", "remove", "Event A"))
    assert m.gmail.events[EVENT]["status"] == "cancelled" and not on_fam(m), out
    assert "couldn't confirm your copy" in (out["said"] + " ".join(m.seen())), out


def test_a_move_elsewhere_after_an_unfinished_one_says_the_copy_is_still_at_its_old_time(m):
    half_moved_to_tomorrow(m)
    writes = on_fam(m)
    out = hand(m, m.he_says("move Event A to 6 tomorrow"), dict(TOMORROW, dates="2026-11-12",
               start=at(18, day=12).isoformat(), end=at(19, day=12).isoformat()))
    assert out["status"] == "executed" and on_fam(m) == writes, out
    assert "still at its old time" in out["said"], out
    assert family_times(m) == ("14:00", "15:00")


def test_a_copy_that_follows_says_nothing_of_being_left_behind(m):
    on_gmail(m)
    on_family(m)
    m.cc._link(EVENT, COPY_UID)
    out = hand(m, m.he_says("move Event A to 4, an hour and a half"), MOVE)
    assert family_times(m) == ("16:00", "17:30"), out
    assert "couldn't confirm" not in out["said"] and "old time" not in out["said"], out


# 5. Small ones: "left" per pair, and a fetch that raises in the rescue.

def test_two_same_title_events_each_with_its_own_copy_never_say_a_copy_was_left(m):
    on_gmail(m)
    on_gmail(m, at(16), at(17), uid="eventb2")                         # another "Event A" later that day
    on_family(m)
    on_family(m, at(16), at(17), uid=OTHER_UID)                        # each with its own copy, at its times
    first, rest, _, _ = m.cc._pool("gmail", [at(14).date()], pair="one")
    mine = {g.raw["id"]: g for g in first if g.calendar == "gmail" and g.title == TITLE}
    assert [c.series for c in mine[EVENT].copies] == [COPY_UID]
    assert [c.series for c in mine["eventb2"].copies] == [OTHER_UID]
    assert all(not g.left and not g.twins and m.cc._pair_notes(g) == [] for g in mine.values()), mine


@pytest.mark.parametrize("error", ["transport", "parse"])
def test_a_fetch_that_raises_in_the_rescue_says_the_copy_is_still_behind(m, monkeypatch, error):
    from harness import ical, net
    half_moved_to_tomorrow(m)
    writes = on_fam(m)

    def fetch(href, *a, **k):
        raise net.TransportError("timeout") if error == "transport" else ical.Unreadable("garbled")
    monkeypatch.setattr(m.cc.client, "fetch", fetch)
    out = hand(m, m.he_says("move Event A to 4 tomorrow again"), AGAIN)
    assert "still behind" in out["said"] and on_fam(m) == writes, out


def test_a_copy_left_behind_is_never_rescued_when_two_current_candidates_could_be_its_copy(m):
    half_moved_to_tomorrow(m)
    m.icloud.force_status = None
    start, end = datetime.fromisoformat(TOMORROW["start"]), datetime.fromisoformat(TOMORROW["end"])
    for uid in (OTHER_UID, "hm-" + "ef" * 16):                         # two that could be its copy, at its new times
        on_family(m, start, end, uid=uid)
    writes, was = on_fam(m), family_times(m)
    out = hand(m, m.he_says("move Event A to 4 tomorrow again"), AGAIN)
    assert on_fam(m) == writes and family_times(m) == was, out
    assert "still at its old time" in out["said"] and "couldn't tell which event on Family" in out["said"], out

"""Harness 0.29.1: the copy he asked for on Family follows a move or removal of its Gmail event, or he is told it stays.

Through Cain's handover, against fake calendars. All names invented.
"""
import json
import re
from datetime import datetime, timezone

import pytest

from harness import ics_edit
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (GMAIL, NY, TZ, Morning, at, change, later,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)

pytestmark = pytest.mark.cain_builds

EVENT, OTHER, TITLE, COPY = "eventa1", "eventb1", "Event A", "Alex - Event A"
UID, UID2 = "hm-" + "ab" * 16, "hm-" + "cd" * 16           # calendar_change._uid's form for an add he asked for
OLD, NEW = ("11 14:00", "11 15:00"), ("11 16:00", "11 17:30")
EARLIER = "may still be at an earlier time"


@pytest.fixture
def m(ledger, tmp_path, clock):
    m = Morning(ledger, tmp_path, clock)
    m.cc.name = lambda: "Alex"
    return m


def on_gmail(m, start=at(14), end=at(15), uid=EVENT, title=TITLE, **extra):
    m.gmail.events[uid] = {"id": uid, "iCalUID": f"{uid}@google.com", "etag": '"1"', "status": "confirmed",
                           "summary": title, "organizer": {"email": GMAIL, "self": True},
                           "start": {"dateTime": start.isoformat(), "timeZone": TZ},
                           "end": {"dateTime": end.isoformat(), "timeZone": TZ}, **extra}


def on_family(m, start=at(14), end=at(15), uid=UID, title=COPY, rule=""):
    """As calendar_change._family_add writes an event he asked for on Family."""
    m.icloud.seed(FAMILY_PATH + uid + ".ics", ics_edit.build(uid, title, start, end, "", rule, TZ, m.clock()))


def both(m):
    on_gmail(m)
    on_family(m)


def gmail(m, uid=EVENT):
    e = m.gmail.events[uid]
    return None if e["status"] == "cancelled" else tuple(
        datetime.fromisoformat(e[k]["dateTime"]).astimezone(NY).strftime("%d %H:%M") for k in ("start", "end"))


def family(m, uid=UID):
    if FAMILY_PATH + uid + ".ics" not in m.icloud.events:
        return None
    ics = m.icloud.events[FAMILY_PATH + uid + ".ics"][1]
    return tuple(datetime.strptime(re.search(rf"{line}:(\S+)", ics).group(1), "%Y%m%dT%H%M%SZ")
                 .replace(tzinfo=timezone.utc).astimezone(NY).strftime("%d %H:%M") for line in ("DTSTART", "DTEND"))


def writes(m):
    return len([x for x in m.icloud.log if x[0] in ("PUT", "DELETE")])


def hand(m, *changes):
    out = m.handover(paired=OWNER, message=m.he_says("the change he asked for"),
                     change={"changes": [dict(c, every="", kind="") for c in changes]})
    nothing_he_shouldnt_see(m, out)
    return out


def move(m, start=at(16), end=at(17, 30), on="2026-11-11", title=TITLE):
    return hand(m, change("gmail", "move", title, on, start.isoformat(), end.isoformat()))


def remove(m, on="2026-11-11", title=TITLE):
    return hand(m, change("gmail", "remove", title, on))


def stranded(m):
    """A move to tomorrow lands on Gmail and Family refuses the copy: said at once, and it stays today at 2."""
    both(m)
    m.icloud.force_status = 403
    out = move(m, at(16, day=12), at(17, 30, day=12))
    assert "Partly done" in out["said"] and "on Gmail, not on the Family copy" in out["said"], out
    assert gmail(m)[0] == "12 16:00" and family(m) == OLD
    m.icloud.force_status = None


@pytest.mark.parametrize("act, done", [(move, NEW), (remove, None)])
@pytest.mark.parametrize("title, where", [(COPY, f"(Gmail, and \u201c{COPY}\u201d on Family)"), (TITLE, "(Gmail and Family)")])
def test_the_copy_goes_along_and_undo_puts_both_back(m, act, done, title, where):
    on_gmail(m)
    on_family(m, title=title)
    out = act(m)
    assert out["status"] == "executed" and where in out["said"] and gmail(m) == family(m) == done, out
    assert m.undo()["status"] == "undone" and gmail(m) == family(m) == OLD
    act(m)                                                             # and what was recorded doesn't hold it back
    assert gmail(m) == family(m) == done


@pytest.mark.parametrize("first", ["gmail", "family"])
def test_the_event_and_its_copy_both_named_is_one_change(m, first):
    both(m)
    ask = [change(c, "move", TITLE, start=at(16).isoformat(), end=at(17, 30).isoformat()) for c in ("gmail", "family")]
    out = hand(m, *(ask if first == "gmail" else ask[::-1]))
    assert out["status"] == "executed" and gmail(m) == family(m) == NEW and writes(m) == 1, out


def test_a_copy_he_names_too_is_not_said_to_stay(m):
    on_gmail(m)
    on_family(m, uid="made-by-hand-1")
    out = hand(m, *(change(c, "move", TITLE, start=at(16).isoformat(), end=at(17, 30).isoformat())
                    for c in ("gmail", "family")))
    assert gmail(m) == family(m, "made-by-hand-1") == NEW and "stays as it is" not in out["said"], out


LONG, OWN = "Session with Dr. Reed (telehealth)", "Alex - Reed session"


@pytest.mark.parametrize("act, done", [(move, NEW), (remove, None)])
def test_a_copy_under_its_own_title_follows_and_is_named(m, act, done):
    on_gmail(m, title=LONG)
    on_family(m, title=OWN)
    c = change("gmail", "remove", LONG)
    seen = m.cc._preview_of(m.cc._plan_all({"changes": [dict(c, every="", kind="")]}, "preview")[0], [])
    assert OWN in seen.lines[0] and OWN in seen.summary[0]
    out = act(m, title=LONG)
    assert out["status"] == "executed" and f"(Gmail, and \u201c{OWN}\u201d on Family)" in out["said"], out
    assert gmail(m) == family(m) == done
    assert m.undo()["status"] == "undone" and gmail(m) == family(m) == OLD


@pytest.mark.parametrize("act", [move, remove])
@pytest.mark.parametrize("why, own, other", [
    ("more than one event could be the match", OWN, "Lunch"),
    ("don't clearly match", "Alex - Dentist", ""),
    ("don't clearly match", "Alex - Doctor session", ""),              # only words for the kind of event
    ("don't clearly match", "Alex Reed session", ""),
])
def test_his_own_event_then_that_isnt_surely_the_copy_is_said_to_stay(m, act, why, own, other):
    on_gmail(m, title=LONG)
    on_family(m, title=own)
    if other:
        on_gmail(m, uid=OTHER, title=other)
    out = act(m, title=LONG)
    assert out["status"] == "executed" and gmail(m) != OLD and family(m) == OLD and not writes(m), out
    assert f"\u201c{own}\u201d on Family stays as it is" in out["said"] and why in out["said"], out


@pytest.mark.parametrize("act", [move, remove])
@pytest.mark.parametrize("child", ["Robin - Reed session", "School day", "Alexa - Reed session"])
def test_a_childs_event_then_is_untouched_and_not_mentioned(m, act, child):
    on_gmail(m, title=LONG)
    on_family(m, title=child)
    out = act(m, title=LONG)
    assert gmail(m) != OLD and family(m) == OLD and not writes(m) and "Family" not in out["said"], out


def test_no_copy_is_no_word_about_family(m):
    on_gmail(m)
    out = move(m)
    assert out["said"] == "Done. Moved Event A to 4:00 to 5:30 today (Gmail)", out


def two_copies(m):
    both(m)
    on_family(m, uid=UID2)


@pytest.mark.parametrize("why, seed", [
    ("more than one event could be the match", two_copies),
    ("isn't at the same time", lambda m: (on_gmail(m), on_family(m, at(14, 30), at(15)))),
    ("isn't at the same time", lambda m: (on_gmail(m), on_family(m, end=at(16)))),
    ("I didn't add it there", lambda m: (on_gmail(m), on_family(m, uid="made-by-hand-1"))),
    ("repeating events", lambda m: (on_gmail(m), on_family(m, rule="FREQ=WEEKLY"))),
    ("repeating events", lambda m: (on_gmail(m, recurringEventId="series1"), on_family(m))),
])
@pytest.mark.parametrize("act", [move, remove])
def test_any_doubt_leaves_family_alone_and_says_so(m, act, why, seed):
    seed(m)
    out = act(m)
    assert out["status"] == "executed" and gmail(m) != OLD and "(Gmail)" in out["said"], out
    assert "on Family stays as it is" in out["said"] and why in out["said"] and not writes(m), out


def test_family_not_read_is_said(m, monkeypatch):
    both(m)
    monkeypatch.setattr(m.cc.client, "items_between", lambda *a, **k: None)
    out = move(m)
    assert gmail(m) == NEW and not writes(m) and "I couldn't read all of Family" in out["said"], out


def test_the_card_says_it_before_his_tap(m):
    two_copies(m)
    parts, _ = m.cc._plan_all({"changes": [dict(change("gmail", "remove", TITLE), every="", kind="")]}, "preview")
    seen = m.cc._preview_of(parts, [])
    assert "stays as it is" in seen.lines[-1] and seen.summary[-1] == seen.lines[-1]


def test_ending_a_series_leaves_family_alone_and_says_so(m):
    on_gmail(m, uid="series1", start=at(14, day=4), end=at(15, day=4), recurrence=["RRULE:FREQ=WEEKLY"])
    on_gmail(m, uid="series1_20261111T190000Z", recurringEventId="series1")
    on_family(m, rule="FREQ=WEEKLY")
    hand(m, change("gmail", "end_series", TITLE))
    assert any("on Family stays as it is" in x for x in m.seen()) and not writes(m), m.seen()


def test_a_copy_changed_just_before_its_write_is_left_and_said(m, monkeypatch):
    both(m)
    real = m.gmail.change

    def edited(*a):
        m.icloud.human_edit(FAMILY_PATH + UID + ".ics", COPY, "Something else")
        return real(*a)
    monkeypatch.setattr(m.gmail, "change", edited)
    out = move(m)
    assert "not on the Family copy" in out["said"] and family(m) == OLD and not writes(m), out


@pytest.mark.parametrize("act", [move, remove])
@pytest.mark.parametrize("expired", [False, True])
def test_a_stranded_copy_is_said_by_every_later_change(m, act, expired):
    """The case that held the last build: no link was ever kept, and the undo window is long over."""
    stranded(m)
    if expired:
        m.clock.advance(minutes=1)
        with m.ledger.tx() as db:
            db.execute("UPDATE calendar_changes SET undo_state='none', undo_json='[]'")
    before = writes(m)
    out = act(m, on="2026-11-12")
    assert out["status"] == "executed" and gmail(m) != ("12 16:00", "12 17:30") and EARLIER in out["said"], out
    assert family(m) == OLD and writes(m) == before                    # what is recorded warns, and never writes


def test_a_stranded_copy_never_goes_with_another_event_in_its_old_place(m):
    stranded(m)
    on_gmail(m, uid=OTHER)
    before = writes(m)
    out = remove(m)
    assert gmail(m, OTHER) is None and family(m) == OLD and writes(m) == before, out
    assert "took it as the copy of another event" in out["said"], out


def test_a_record_that_cant_be_read_doesnt_hide_the_others(m):
    both(m)
    move(m)
    with m.ledger.tx() as db:
        db.execute("UPDATE calendar_changes SET settle_json=?", (json.dumps({"parts": [{"steps": [EVENT]}]}),))
    stranded(m)
    assert EARLIER in move(m, on="2026-11-12")["said"]


@pytest.mark.parametrize("fixed", ["moved", "taken off"])
def test_a_copy_he_fixed_by_hand_is_not_warned_about(m, fixed):
    stranded(m)
    m.icloud.remove(FAMILY_PATH + UID + ".ics")
    if fixed == "moved":
        on_family(m, at(16, day=12), at(17, 30, day=12))
    out = move(m, on="2026-11-12")
    assert out["status"] == "executed" and EARLIER not in out["said"] and gmail(m) == NEW, out
    assert family(m) == (NEW if fixed == "moved" else None)            # back in step, it follows again


def test_an_undo_says_when_the_copy_has_moved_on_its_own(m):
    stranded(m)
    m.icloud.remove(FAMILY_PATH + UID + ".ics")
    on_family(m, at(16, day=12), at(17, 30, day=12))
    m.undo()
    assert gmail(m) == OLD and "may not be at that time" in m.seen()[-1], m.seen()[-1]


class Crash(BaseException):
    """The process dies here."""


@pytest.mark.parametrize("act, done", [(move, NEW), (remove, None)])
@pytest.mark.parametrize("landed", [False, True])
def test_a_restart_in_the_middle_finishes_the_pair_and_writes_nothing_twice(m, monkeypatch, act, done, landed):
    both(m)
    name = "replace" if act is move else "remove_at"
    real = getattr(m.cc.client, name)

    def dies(*a, **k):
        if landed:
            real(*a, **k)
        raise Crash()
    monkeypatch.setattr(m.cc.client, name, dies)
    with pytest.raises(Crash):
        act(m)
    monkeypatch.setattr(m.cc.client, name, real)
    m.c.startup()
    for _ in range(4):
        later(m, 2)
    assert gmail(m) == family(m) == done
    assert writes(m) == 1 and len(m.gmail.log) == 1                    # each calendar written once

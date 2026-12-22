"""Harness 0.29.2: the copy he asked for on Family follows a move or removal of its Gmail event, or he is told it stays.

Through Cain's handover, against fake calendars. All names invented.
"""
import re
from datetime import datetime, timezone

import pytest

from harness import effects, ics_edit
from harness.calendar_change import Preview, Refuse
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (GMAIL, NY, TZ, Morning, ask, at, change, later,  # noqa: F401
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


def hand(m, *changes, says="the change he asked for"):
    out = m.handover(paired=OWNER, message=m.he_says(says),
                     change={"changes": [{"every": "", "kind": "", **c} for c in changes]})
    nothing_he_shouldnt_see(m, out)
    return out


def card(m, c):
    return m.cc._preview_of(m.cc._plan_all({"changes": [{"every": "", "kind": "", **c}]}, "preview")[0], [])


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
@pytest.mark.parametrize("title", [COPY, TITLE])
def test_the_copy_goes_along_by_its_title_and_undo_puts_both_back(m, act, done, title):
    on_gmail(m)
    on_family(m, title=title)
    out = act(m)
    assert out["status"] == "executed" and gmail(m) == family(m) == done, out
    assert f"(Gmail, and \u201c{title}\u201d on Family)" in out["said"], out
    assert m.undo()["status"] == "undone" and gmail(m) == family(m) == OLD
    act(m)                                                             # and what was recorded doesn't hold it back
    assert gmail(m) == family(m) == done


@pytest.mark.parametrize("uid", [UID, "made-by-hand-1"])
@pytest.mark.parametrize("step", [1, -1])
def test_an_event_and_its_copy_both_named_each_move_once(m, uid, step):
    on_gmail(m)
    on_family(m, uid=uid)
    out = hand(m, *[change(c, "move", TITLE, start=at(16).isoformat(), end=at(17, 30).isoformat())
                    for c in ("gmail", "family")][::step], says="move Event A to 4 on Gmail and on Family")
    assert gmail(m) == family(m, uid) == NEW and writes(m) == 1 and "stays as it is" not in out["said"], out


def test_every_family_event_it_changes_is_named(m):
    """PT has the copy Harness made ("Alex - PT"); he asked for another beside it. The card and the answer name both."""
    on_family(m, at(12), at(13), title="Alex - PT visit")
    c = change("gmail", "move", "PT", start=at(16).isoformat(), end=at(17).isoformat())
    names = "(Gmail, and \u201cAlex - PT\u201d and \u201cAlex - PT visit\u201d on Family)"
    assert names in card(m, c).summary[0]
    out = hand(m, c)
    assert names in out["said"] and family(m)[0] == "11 16:00" and m.copy_times() == ("16:00", "17:00"), out


def test_two_days_at_once_name_the_copies_and_neither_is_said_to_stay(m):
    both(m)
    on_gmail(m, at(14, day=12), at(15, day=12), uid=OTHER)
    on_family(m, at(14, day=12), at(15, day=12), uid=UID2, title="Alex (Event) A")
    out = remove(m, on="2026-11-11,2026-11-12")
    assert ", Gmail, and \u201cAlex - Event A\u201d and \u201cAlex (Event) A\u201d on Family" in out["said"], out
    assert family(m) is family(m, UID2) is None and "stays" not in out["said"], out


def test_a_second_copy_at_another_time_is_said_to_stay_and_where(m):
    both(m)
    on_family(m, at(18), at(19), uid=UID2)
    out = move(m)
    assert family(m) == NEW and family(m, UID2) == ("11 18:00", "11 19:00"), out
    assert "on Family stays as it is (today, 6:00 PM to 7:00 PM)" in out["said"], out


LONG, OWN = "Session with Dr. Reed (telehealth)", "Alex - Reed session"


@pytest.mark.parametrize("act, done", [(move, NEW), (remove, None)])
def test_a_copy_under_its_own_title_follows_and_is_named(m, act, done):
    on_gmail(m, title=LONG)
    on_family(m, title=OWN)
    seen = card(m, change("gmail", "remove", LONG))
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
    ("starts with another name", "Robin - Reed session", ""),          # the same title on both: still not his to take
])
def test_his_own_event_then_that_isnt_surely_the_copy_is_said_to_stay(m, act, why, own, other):
    title = own if "Robin" in own else LONG
    on_gmail(m, title=title)
    on_family(m, title=own)
    if other:
        on_gmail(m, uid=OTHER, title=other)
    out = act(m, title=title)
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
    ("I didn't add it there", lambda m: (on_gmail(m), on_family(m, uid="made-by-hand-1", title=TITLE))),
    ("I didn't add it there", lambda m: (on_gmail(m, title="Robin - Event A"),
                                         on_family(m, uid="made-by-hand-1", title="Robin - Event A"))),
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
    seen = card(m, change("gmail", "remove", TITLE))
    assert "stays as it is" in seen.lines[-1] and seen.summary[-1] == seen.lines[-1]


@pytest.mark.parametrize("read, why", [
    (lambda r: r, "\u201cAlex - Event A\u201d and \u201cEvent A\u201d on Family stay as they are"),
    (lambda r: None, "I couldn't read Family, so any copy of it there stays"),
    (lambda r: type(r)([], 1), "I couldn't read all of Family, so any other copy of it there stays")])
def test_ending_a_series_leaves_family_alone_and_says_so(m, monkeypatch, read, why):
    on_gmail(m, uid="series1", start=at(14, day=4), end=at(15, day=4), recurrence=["RRULE:FREQ=WEEKLY"])
    on_gmail(m, uid="series1_20261111T190000Z", recurringEventId="series1")
    on_family(m, rule="FREQ=WEEKLY")
    on_family(m, uid=UID2, title=TITLE)
    real = m.cc.client.items_between
    monkeypatch.setattr(m.cc.client, "items_between", lambda *a, **k: read(real(*a, **k)))
    out = hand(m, change("gmail", "end_series", TITLE), says="end Event A from now on")
    assert "End Event A from" in out["said"] and why in out["said"] and not writes(m), out


def test_ending_a_series_that_isnt_there_is_a_plain_answer(m):
    on_gmail(m)
    with pytest.raises(Refuse, match="I can't find Event A repeating"):
        m.cc._plan(dict(change("gmail", "end_series", TITLE), every="", kind=""), "k")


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
def test_a_stranded_copy_is_said_by_every_later_change(m, act):
    """The case that held the last build: no link was ever kept, and the undo window is long over."""
    stranded(m)
    with m.ledger.tx() as db:
        db.execute("UPDATE calendar_changes SET undo_state='none', undo_json='[]'")
    on_family(m, at(16, day=12), at(17, 30, day=12), uid=UID2)         # one he added since is held back too, and said
    before = writes(m)
    out = act(m, on="2026-11-12")
    assert out["status"] == "executed" and gmail(m) != ("12 16:00", "12 17:30") and EARLIER in out["said"], out
    assert family(m) == OLD and writes(m) == before                    # what is recorded warns, and never writes
    assert "stays as it is: an earlier copy may still be there too" in out["said"], out


def test_a_stranded_copy_never_goes_with_another_event_in_its_old_place(m):
    stranded(m)
    on_gmail(m, uid=OTHER)
    before = writes(m)
    out = remove(m)
    assert gmail(m, OTHER) is None and family(m) == OLD and writes(m) == before, out
    assert "took it as the copy of another event" in out["said"], out


@pytest.mark.parametrize("record, ident", [("{\"parts\": [\"%s", EVENT), ('{"parts": [{"steps": ["%s"]}]}', UID)])
def test_a_record_that_cant_be_read_holds_the_copy_back(m, record, ident):
    both(m)
    move(m, at(15), at(16))
    with m.ledger.tx() as db:
        db.execute("UPDATE calendar_changes SET settle_json=?", (record % ident,))
    out = move(m)
    assert gmail(m) == NEW and family(m) == ("11 15:00", "11 16:00") and "can't read the record" in out["said"], out


def test_an_earlier_copy_that_cant_be_checked_never_stops_his_change(m, monkeypatch):
    stranded(m)

    def down(*a):
        raise OSError("no network")
    monkeypatch.setattr(m.cc.client, "fetch", down)
    out = move(m, on="2026-11-12")
    assert gmail(m) == NEW and family(m) == OLD and "I couldn't check an earlier copy" in out["said"], out


@pytest.mark.parametrize("fixed", ["moved", "taken off"])
def test_a_copy_he_fixed_by_hand_is_not_warned_about(m, fixed):
    stranded(m)
    m.icloud.remove(FAMILY_PATH + UID + ".ics")
    if fixed == "moved":
        on_family(m, at(16, day=12), at(17, 30, day=12))
    out = move(m, on="2026-11-12")
    assert out["status"] == "executed" and EARLIER not in out["said"] and gmail(m) == NEW, out
    assert family(m) == (NEW if fixed == "moved" else None)            # back in step, it follows again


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


STAYS, GOES = {"kind": "family_stays"}, {"kind": "family_goes"}


def add_on_family(title=TITLE, start=at(14), end=at(15)):
    return change("family", "add", title, "", start.isoformat(), end.isoformat())


@pytest.mark.parametrize("step", [1, -1])
@pytest.mark.parametrize("title, status", [(COPY, "executed"), (TITLE, "waiting for his tap")])
def test_put_on_family_and_off_gmail_in_one_request_stays_on_family(m, step, title, status):
    """It is there already; under another title the add waits on a card of its own and the removal runs without it."""
    both(m)
    out = hand(m, *[add_on_family(title), change("gmail", "remove", TITLE)][::step])
    assert out["status"] == status and gmail(m) is None and family(m) == OLD and not writes(m), out


def test_a_retry_of_only_the_gmail_half_still_leaves_family(m, monkeypatch):
    """The add lands, Gmail refuses the removal as stale once, and the change offered again is only the removal."""
    on_gmail(m, title=LONG)
    before, real, tries = set(m.icloud.events), m.gmail.drop, []

    def stale_once(address, uid, etag):
        tries.append(m.gmail.events[uid].update(etag='"2"'))
        return real(address, uid, etag)
    monkeypatch.setattr(m.gmail, "drop", stale_once)
    out = hand(m, add_on_family(OWN), change("gmail", "remove", LONG))
    added = set(m.icloud.events) - before
    assert len(tries) == 2 and gmail(m) is None and len(added) == 1, out


def test_an_unrelated_family_add_then_doesnt_hold_the_copy_back(m):
    both(m)
    out = hand(m, change("gmail", "remove", TITLE), add_on_family("Dentist"))
    assert gmail(m) is None and family(m) is None, out


def two(m):
    """Event A and Lunch, each with the copy he asked for on Family."""
    both(m)
    on_gmail(m, at(18), at(19), uid=OTHER, title="Lunch")
    on_family(m, at(18), at(19), uid=UID2, title="Alex - Lunch")
    return (change("gmail", "move", TITLE, start=at(16).isoformat(), end=at(17, 30).isoformat()),
            change("gmail", "move", "Lunch", start=at(20).isoformat(), end=at(21).isoformat()))


def test_each_event_has_its_own_answer_about_family(m):
    a, lunch = two(m)
    out = hand(m, a | STAYS, lunch | GOES, says="Move Event A to 4 but leave it on Family. Move Lunch to 8")
    assert gmail(m) == NEW and family(m) == OLD and gmail(m, OTHER)[0] == family(m, UID2)[0] == "11 20:00", out
    assert out["said"].count("as you asked") == 1 and "\u201cAlex - Event A\u201d on Family stays" in out["said"], out


@pytest.fixture
def silent(m):
    """Cain hands changes over without the answer about Family."""
    m.cain_answers = False
    return m


@pytest.mark.parametrize("c, says, kind", [
    (change("gmail", "move", TITLE, start=at(16).isoformat(), end=at(17, 30).isoformat()),
     "Only move the Gmail one to 4", STAYS),
    (change("gmail", "remove", TITLE), "take Event A off today", GOES),
    (change("gmail", "end_series", TITLE), "no Event A today", GOES),                         # taken as that one day
    (change("gmail", "remove", "PT"), "cancel PT", GOES)])                                    # Harness's own copy
def test_a_copy_touched_without_an_answer_changes_nothing_and_only_cain_hears(silent, c, says, kind):
    m = silent
    both(m)
    mid, shown = m.he_says(says), len(m.seen())
    for _ in range(2):                                                 # the same again is answered the same
        out = m.handover(paired=OWNER, message=mid, change={"changes": [dict(c, every="", kind="")]})
        name = "Alex - PT" if c["title"] == "PT" else COPY
        assert f"this also touches \u201c{name}\u201d on Family" in out["said"] and "family_goes" in out["said"], out
        assert not m.gmail.log and not writes(m) and len(m.seen()) == shown and not out["cards"], out
    out = m.handover(paired=OWNER, message=mid, change={"changes": [dict(c, every="", **kind)]})
    assert out["status"] == "executed" and m.gmail.log and writes(m) == (kind is GOES), out


def test_one_days_answer_never_stands_for_another_day(silent):
    """The same title on two days: today's copy has its own item, tomorrow's was left unanswered."""
    m = silent
    both(m)
    on_gmail(m, at(14, day=12), at(15, day=12), uid=OTHER)
    on_family(m, at(14, day=12), at(15, day=12), uid=UID2)
    today, tomorrow = [change("gmail", "remove", TITLE), change("family", "remove", TITLE)], "2026-11-12"
    out = hand(m, *today, change("gmail", "remove", TITLE, tomorrow))
    assert "family_goes" in out["said"] and not m.gmail.log and not writes(m), out
    out = hand(m, *today)                                              # its own item is the answer
    assert out["status"] == "executed" and gmail(m) is family(m) is None and family(m, UID2), out


@pytest.mark.parametrize("weekly", [False, True])
def test_an_event_with_no_copy_needs_no_answer(silent, weekly):
    m = silent
    on_gmail(m, **({"recurrence": ["RRULE:FREQ=WEEKLY"]} if weekly else {}))
    out = hand(m, change("gmail", "remove", TITLE))
    assert m.gmail.log and "Family" not in out["said"], out


def test_a_repeating_copy_is_never_touched_so_needs_no_answer(silent):
    m = silent
    on_gmail(m)
    on_family(m, rule="FREQ=WEEKLY")
    out = hand(m, change("gmail", "remove", TITLE))
    assert gmail(m) is None and not writes(m) and "I leave repeating events" in out["said"], out


@pytest.mark.parametrize("title", [TITLE, "PT"])
def test_a_request_saved_before_the_answer_existed_runs_once_as_it_would_have(silent, monkeypatch, title):
    """Taken by the version before, run by this one: its own copy goes along as then; one he asked for stays, said."""
    m = silent
    both(m)
    real = m.ledger.get_meta
    monkeypatch.setattr(m.ledger, "get_meta", lambda k, *a: None if k.startswith("job_ask_family:") else real(k, *a))
    out = hand(m, change("gmail", "remove", title))
    assert out["status"] == "executed" and len(m.gmail.log) == 1 and writes(m) == (title == "PT"), out
    assert title == "PT" or family(m) == OLD and "I wasn't told whether it should change too" in out["said"]
    for _ in range(3):
        later(m, 5)
    assert len(m.gmail.log) == 1 and writes(m) == (title == "PT")


def test_family_not_read_holds_a_change_whose_copy_should_stay_or_isnt_answered(silent, monkeypatch):
    m = silent
    both(m)
    monkeypatch.setattr(m.cc, "_pool", lambda *a, real=m.cc._pool, **k: (*real(*a, **k)[:3], ["Family"]))
    for kind, says in ((STAYS, "Nothing changed: I couldn't read all of Family"), ({}, "any copy of \u201cEvent A\u201d")):
        out = hand(m, change("gmail", "remove", TITLE) | kind)
        assert says in out["said"] and gmail(m) == OLD and not writes(m), out


def test_a_copy_only_the_run_sees_stops_it_before_any_write(silent, monkeypatch):
    m = silent
    both(m)
    monkeypatch.setattr(m.cc, "preview", lambda *a: Preview([]))        # it couldn't look first
    out = hand(m, change("gmail", "remove", TITLE))
    assert "I wasn't told whether it should" in out["said"] and "Cain" not in out["said"], out
    assert not m.gmail.log and not writes(m) and family(m) == OLD


def test_the_card_keeps_the_answer_about_family_to_its_tap(m, monkeypatch):
    from harness import calendar_change
    monkeypatch.setattr(calendar_change, "CAIN_BUILDS", False)
    monkeypatch.setattr(m.cc, "taps_off", False)
    m.cc.check_changes()                                               # every change needs his tap
    both(m)
    m.tells("take Event A off Gmail, leave it on Family", ask(change("gmail", "remove", TITLE) | {"every": ""} | STAYS))
    assert "on Family stays as it is, as you asked" in m.seen()[-1] and gmail(m) == OLD
    m.tap("Approve")
    assert gmail(m) is None and family(m) == OLD and not writes(m)


@pytest.mark.parametrize("c", [
    change("family", "remove", TITLE) | STAYS, add_on_family() | STAYS,
    change("gmail", "remove", TITLE) | {"kind": "stays"}, change("gmail", "remove", TITLE) | {"kind": "me"}])
def test_a_wrong_answer_about_family_is_refused(c):
    with pytest.raises(effects.ParamError):
        effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [c | {"every": ""}]})


def test_a_repaired_reply_keeps_what_it_says_of_family():
    c = {k: v for k, v in (change("gmail", "remove", TITLE) | STAYS).items() if k != "location"}
    fixed = effects.repair({"type": "proposal", "effect_type": "calendar_change", "params": {"changes": [c]}})
    assert fixed["params"]["changes"][0]["kind"] == "family_stays"


def test_a_copy_that_cant_stay_without_its_gmail_event_is_said_and_nothing_changes(m):
    """PT's copy on Family is the one Harness's sync makes: it would go with the Gmail event a read later."""
    before = m.copy_times()
    out = hand(m, change("gmail", "remove", "PT") | STAYS, says="take PT off Gmail but leave it on Family")
    assert "Nothing changed" in out["said"] and "on Family follows your Gmail event" in out["said"], out
    assert m.copy_times() == before and not writes(m) and not m.gmail.log


@pytest.mark.parametrize("act, done", [(move, NEW), (remove, None)])
def test_harness_own_busy_block_then_is_no_rival(m, act, done):
    both(m)
    on_gmail(m, uid="hs" + "0a" * 16, title="Busy (family)",
             extendedProperties={"private": {"harness": "onesync"}})
    on_family(m, uid=UID2, title="Alex - Lunch", start=at(18), end=at(19))
    out = act(m)
    assert gmail(m) == family(m) == done and "stays" not in out["said"], out

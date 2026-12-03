"""Round 1 of fixes to PR 76 (Harness 0.26.1, Nov 28): six findings, each with its tests. All names, ids and places
are invented.

1. The "approving" mark never lapses on time: it is saved with the removal's pending record in one transaction
   before the removal is sent, and a lost answer is settled by reading the copy back.
2. Each copy has one lifecycle record, keyed on its Gmail calendar, event id and day of the series, and a create is
   sent only while it says "never", checked under the same lock as the pending record and the send.
3. An absence is "household" only when the copy was last seen live as Harness's own and no record of its own
   explains it; otherwise uncertain. A household removal gets a card to put it back or leave it off, and a move of a
   copy kept off is said once.
4. The purged card's event is looked up by its iCalUID across his calendars before the card, and read again at his
   tap: back, or a lookup that can't say, takes nothing off.
5. The Gmail event's revision is kept in the pending record before each write, and a write settled later is checked
   against it.
6. The first-day check probes If-Match, If-None-Match, ETag stability and listing on the real Family calendar.
"""
import json
import sqlite3
import threading
from datetime import datetime, timezone

import pytest

from harness import caldav, copy_check, family_copy
from fakes import result
from fake_caldav import FakeICloud, HttpResponse, no_network  # noqa: F401  (autouse)
from test_family_copy_follows import (ALARM, DAY, INSTANCE, ORIGINAL, at, copy_path, copy_times, m, moved_by_hand,
                                      row, sync)  # noqa: F401
from test_family_copy_round3 import FIXTURES, TZ, checker, copy_writes, purge
from test_family_copy_round4 import purged_and_due


def deletes(m):
    return [x for x in copy_writes(m) if x[0] == "DELETE"]


def creates(m):
    return [x for x in copy_writes(m) if x[0] == "PUT" and x[2].get("If-None-Match") == "*"]


def removal_card(m):
    """His coffee copy, its Gmail day cancelled, and the card that offers the copy off."""
    sync(m)
    m.gmail.events[INSTANCE]["status"] = "cancelled"
    out = m.tells("the family copy of my coffee is stale", result({"type": "answer", "text": "Hm."}))
    assert out["status"] == "waiting for his tap", out
    return m.icloud.events[copy_path(m)][0]


def meta(m, *keys):
    """Read from a connection of its own, as anything else on the Pi would see it (the write runs on its thread)."""
    with sqlite3.connect(m.ledger.path) as db:
        return dict(db.execute(f"SELECT key, value FROM meta WHERE key IN ({','.join('?' * len(keys))})",
                               keys).fetchall())


# -- 1. the approving mark ----------------------------------------------------------------------------------------

def test_1_the_mark_and_the_removals_pending_record_are_saved_together_before_it_is_sent(m):
    shown = removal_card(m)
    seen = {}

    def look():
        got = meta(m, family_copy.SUPPRESS + m.key, family_copy.VERSION + m.key)
        seen["mark"] = json.loads(got[family_copy.SUPPRESS + m.key])
        seen["pending"] = json.loads(got[family_copy.VERSION + m.key])["pending"]
    m.icloud.before_write = look
    m.tap("Approve")
    assert seen["mark"]["why"] == "approving" and seen["mark"]["from"] == shown
    assert seen["pending"]["op"] == "delete" and seen["pending"]["from"] == shown and not seen["pending"]["landed"]


def test_1_the_mark_never_lapses_on_time(m):
    family_copy.suppress(m.ledger, m.key, "approving", sent_over='"v"', uid="hx-x")
    m.clock.advance(hours=30)
    assert family_copy.suppressed(m.ledger, m.key)["why"] == "approving"


def test_1_a_lost_answer_with_the_copy_gone_is_asked_off(m):
    removal_card(m)
    m.icloud.drop_response_next = True                      # it lands; the answer is lost
    m.tap("Approve")
    assert copy_path(m) not in m.icloud.events
    assert family_copy.suppressed(m.ledger, m.key)["why"] == "asked_off" and row(m)["state"] == "asked_off"
    assert family_copy.life(m.ledger, m.key) == "asked_off"


def test_1_a_lost_answer_with_the_copy_still_at_the_shown_version_is_a_failed_removal(m):
    shown = removal_card(m)
    m.icloud.force_status = 503                             # not applied, no answer
    m.tap("Approve")
    assert m.icloud.events[copy_path(m)][0] == shown
    assert family_copy.suppressed(m.ledger, m.key) is None and row(m)["state"] == "live"


def test_1_a_lost_answer_with_the_copy_changed_since_is_held_apart(m):
    removal_card(m)
    body = m.icloud.events[copy_path(m)][1]

    def edit():                                             # someone adds an alert just as the removal goes
        m.icloud.seed(copy_path(m), body.replace("END:VEVENT", ALARM + "\r\nEND:VEVENT", 1))
        m.icloud.force_status = 503
    m.icloud.before_write = edit
    m.tap("Approve")
    assert copy_path(m) in m.icloud.events and row(m)["state"] == "hands_off"
    assert family_copy.suppressed(m.ledger, m.key) is None and family_copy.life(m.ledger, m.key) == "held_apart"


def test_1_a_mark_left_by_a_removal_cut_off_is_settled_by_reading_the_copy_back(m):
    """Harness stopped between saving the mark and hearing back: the sync reads the copy back, never lets it lapse."""
    sync(m)
    shown = m.icloud.events[copy_path(m)][0]
    family_copy.suppress(m.ledger, m.key, "approving", sent_over=shown, uid=row(m)["uid"])
    del m.icloud.events[copy_path(m)]                       # the removal landed before Harness was cut off
    m.clock.advance(hours=2)
    for _ in range(3):
        sync(m)
    assert family_copy.suppressed(m.ledger, m.key)["why"] == "asked_off" and row(m)["state"] == "asked_off"
    assert copy_path(m) not in m.icloud.events and not creates(m)[1:]


def test_1_a_cut_off_mark_whose_copy_is_still_there_unchanged_is_cleared(m):
    sync(m)
    shown = m.icloud.events[copy_path(m)][0]
    family_copy.suppress(m.ledger, m.key, "approving", sent_over=shown, uid=row(m)["uid"])
    m.clock.advance(minutes=family_copy.SETTLE_APPROVING_AFTER.seconds // 60 - 1)
    sync(m)
    assert family_copy.suppressed(m.ledger, m.key)["why"] == "approving"          # a card may still be at it
    m.clock.advance(minutes=2)
    sync(m)
    assert family_copy.suppressed(m.ledger, m.key) is None and row(m)["state"] == "live"


# -- 2. the lifecycle record ---------------------------------------------------------------------------------------

def test_2_the_lifecycle_is_kept_by_calendar_event_and_day(m):
    sync(m)
    src = family_copy.source_of(m.ledger, m.key)
    ident = family_copy.life_id("Owner@Gmail.com", *src)
    assert ident.endswith(f"|{src[1]}") and family_copy.life(m.ledger, m.key) == "live"
    assert family_copy.life_id("a@gmail.com", "u@google.com", "") == "a@gmail.com|u@google.com|series"
    m.icloud.seed(copy_path(m), m.icloud.events[copy_path(m)][1].replace("END:VEVENT", ALARM + "\r\nEND:VEVENT", 1))
    sync(m)
    assert row(m)["state"] == "hands_off" and family_copy.life(m.ledger, m.key) == "held_apart"


@pytest.mark.parametrize("state", ["live", "held_apart", "asked_off", "household", "uncertain"])
def test_2_any_lifecycle_but_never_refuses_a_create_even_with_no_address(m, state):
    sync(m)
    del m.icloud.events[copy_path(m)]
    with m.ledger.tx() as db:                               # the row says it may be made again, with no address
        db.execute("UPDATE family_copies SET state='cancelled', href='' WHERE key=?", (m.key,))
        m.ledger.set_meta(family_copy._life_key(m.ledger, m.key), json.dumps({"state": state}), db)
    before = len(creates(m))
    for _ in range(3):
        sync(m)
    assert len(creates(m)) == before and copy_path(m) not in m.icloud.events


def test_2_a_copy_never_made_is_created_and_an_unreadable_lifecycle_refuses(m):
    assert family_copy.life(m.ledger, m.key) == "never"
    family_copy._set_meta(m.ledger, family_copy._life_key(m.ledger, m.key), "{not json")
    sync(m)
    assert not creates(m)
    with m.ledger.tx() as db:
        db.execute("DELETE FROM meta WHERE key=?", (family_copy._life_key(m.ledger, m.key),))
    sync(m)
    assert len(creates(m)) == 1 and family_copy.life(m.ledger, m.key) == "live"


def test_2_the_create_checks_its_lifecycle_and_sends_under_one_lock(m):
    held = {}

    def other_thread_tries():
        t = threading.Thread(target=lambda: held.update(free=family_copy._CREATING.acquire(blocking=False)))
        t.start()
        t.join()
        if held["free"]:
            family_copy._CREATING.release()
        held["pending"] = family_copy.pending_state(m.ledger, m.key)[1]
    m.icloud.before_write = other_thread_tries
    sync(m)
    assert held["free"] is False and held["pending"]["op"] == "create"


# -- 3. absence, honestly -------------------------------------------------------------------------------------------

def household(m):
    sync(m)
    del m.icloud.events[copy_path(m)]
    for _ in range(family_copy.READS_BEFORE_REMOVING + 1):
        sync(m)
    assert row(m)["state"] == "removed" and family_copy.suppressed(m.ledger, m.key)["why"] == "household"
    m.c.family_copy = m.copier
    m.c.callbacks.family_copy = m.copier
    assert m.copier.household_cards(m.c.config.owner_user_id) == 1
    m.c.tick()
    return m.seen()[-1]


def test_3_a_copy_last_seen_as_harnesss_own_and_taken_off_gets_a_line_and_a_card(m):
    text = household(m)
    assert "Someone took the Family copy “Alex - Coffee” on Thu Nov 12 off Family" in text
    assert "later changes to its Gmail event won't show on Family. Put it back, or leave it off?" in text
    assert "removed by someone, not put back" in m.copier.digest_line()
    assert m.copier.household_cards(m.c.config.owner_user_id) == 0          # one card, once


def test_3_put_it_back_makes_the_copy_again_at_its_events_time_then(m):
    household(m)
    moved_by_hand(m, at(13, day=DAY), at(14, day=DAY))
    m.tap("Put it back")
    sync(m)
    assert copy_path(m) in m.icloud.events and copy_times(m) == (at(13, day=DAY), at(14, day=DAY))
    assert row(m)["state"] == "live" and family_copy.life(m.ledger, m.key) == "live"


def test_3_leave_it_off_keeps_it_off_and_a_move_meanwhile_is_said_once(m):
    household(m)
    m.tap("Leave it off")
    moved_by_hand(m, at(13, day=DAY), at(14, day=DAY))
    for _ in range(3):
        sync(m)
    assert copy_path(m) not in m.icloud.events
    line = m.copier.digest_line()
    assert line.count("the Gmail event of Coffee Nov 12 moved while its Family copy is off") == 1
    assert len(m.ledger.db.execute("SELECT * FROM events WHERE kind=?",
                                   (family_copy.MOVED_OFF_EVENT,)).fetchall()) == 1


def test_3_gone_while_a_write_of_harnesss_own_is_undecided_is_uncertain_not_household(m):
    sync(m)
    family_copy.note_write(m.ledger, m.key, m.icloud.events[copy_path(m)][0], landed=False, op="put",
                           wrote=(row(m)["title"], ORIGINAL, at(9, 30, day=DAY)), before=(row(m)["title"], ORIGINAL,
                                                                                         at(9, 30, day=DAY)),
                           prior_body="", intended="")
    del m.icloud.events[copy_path(m)]
    for _ in range(family_copy.READS_BEFORE_REMOVING + 2):
        sync(m)
    assert row(m)["state"] == "uncertain" and family_copy.suppressed(m.ledger, m.key) is None
    assert copy_path(m) not in m.icloud.events and m.copier.household_due() == []
    assert "the Family copy of Coffee Nov 12 is gone from Family, and I can't tell whether someone took it off" \
        in m.copier.digest_line()


def test_3_gone_without_ever_being_seen_as_harnesss_own_is_uncertain(m):
    sync(m)
    d = family_copy.version(m.ledger, m.key)
    d.pop("seen_own", None)
    family_copy._set_version(m.ledger, m.key, d)
    del m.icloud.events[copy_path(m)]
    m.icloud.before_write = None
    for _ in range(family_copy.READS_BEFORE_REMOVING):
        m.feeds.generation += 1
        m.copier._sync()
    assert row(m)["state"] == "uncertain" and family_copy.life(m.ledger, m.key) == "uncertain"


# -- 4. a purged event, looked up before the card and again at his tap -------------------------------------------

def test_4_lost_access_or_a_wrong_scope_is_unknown_never_purged(m):
    sync(m)
    purge(m)
    m.gmail.purge_answer = "unknown"
    for _ in range(family_copy.MISSING_404S + 2):
        sync(m)
    assert m.copier.purged_due() == [] and "Google no longer has" not in m.copier.digest_line()


def test_4_found_on_another_of_his_calendars_is_not_purged(m):
    sync(m)
    purge(m)
    m.gmail.purge_answer = "found"
    for _ in range(family_copy.MISSING_404S + 2):
        sync(m)
    assert m.copier.purged_due() == []


def test_4_the_card_isnt_offered_once_the_event_is_found_again(m):
    purged_and_due(m)
    m.gmail.purge_answer = "found"
    assert m.c._purged_copy_cards() == 0 and m.copier.purged_due() == []
    assert m.ledger.get_meta(family_copy.PURGED + m.key) is None


def test_4_an_event_back_at_his_tap_takes_nothing_off_and_the_reply_says_so(m):
    purged_and_due(m)
    event = {"id": INSTANCE, "iCalUID": "s0ai2c7kb1mbia2n4mdl3e6p10@google.com", "etag": '"c9"',
             "status": "confirmed", "summary": "Coffee with Chris", "recurringEventId": "s0ai2c7kb1mbia2n4mdl3e6p10",
             "organizer": {"email": "owner@gmail.com", "self": True},
             "originalStartTime": {"dateTime": ORIGINAL.isoformat(), "timeZone": TZ},
             "start": {"dateTime": ORIGINAL.isoformat(), "timeZone": TZ},
             "end": {"dateTime": at(9, 30, day=DAY).isoformat(), "timeZone": TZ}}
    assert m.c._purged_copy_cards() == 1
    m.c.tick()
    m.gmail.events[INSTANCE] = event                        # back before his tap
    m.tap("Approve")
    assert not deletes(m) and copy_path(m) in m.icloud.events
    assert any("its Gmail event is back on your Gmail calendar, so nothing was taken off" in x for x in m.seen())
    assert m.ledger.get_meta(family_copy.PURGED + m.key) is None


def test_4_a_lookup_that_cant_say_at_his_tap_takes_nothing_off(m):
    purged_and_due(m)
    assert m.c._purged_copy_cards() == 1
    m.c.tick()
    m.gmail.purge_answer = "unknown"
    m.tap("Approve")
    assert not deletes(m) and copy_path(m) in m.icloud.events
    assert any("I couldn't confirm Google no longer has its Gmail event" in x for x in m.seen())


# -- 5. the source revision in the pending record -----------------------------------------------------------------

def test_5_the_gmail_revision_is_in_the_pending_record_before_each_write(m):
    seen = {}

    def peek(name):
        def look():
            seen[name] = family_copy.pending_state(m.ledger, m.key)[1]
        return look
    m.icloud.before_write = peek("create")
    sync(m)
    moved_by_hand(m, at(13, day=DAY), at(14, day=DAY))
    m.icloud.before_write = peek("move")
    sync(m)
    assert seen["create"]["src_rev"] == '"c1"' and seen["move"]["src_rev"] == '"c2"'


def test_5_a_write_settled_later_is_checked_against_its_source_revision(m, monkeypatch):
    sync(m)
    moved_by_hand(m, at(13, day=DAY), at(14, day=DAY))
    m.icloud.drop_response_next = True                      # it lands; the answer is lost
    monkeypatch.setattr(m.copier.client, "fetch", lambda href: (caldav.Outcome("unknown"), ""))
    sync(m)                                                 # and the read again can't say: undecided
    monkeypatch.undo()
    assert family_copy.pending_state(m.ledger, m.key)[1]["src_rev"] == '"c2"'
    calls = []
    real = m.copier._verify
    monkeypatch.setattr(m.copier, "_verify", lambda r, w, rev: (calls.append(rev), real(r, w, rev)))
    moved_by_hand(m, at(15, day=DAY), at(16, day=DAY))      # the event moves on before the write is settled
    m.clock.advance(hours=2)
    sync(m)
    assert calls and calls[0] == '"c2"'
    assert copy_times(m) == (at(15, day=DAY), at(16, day=DAY)) and row(m)["state"] == "live"


# -- 6. the first-day probes ---------------------------------------------------------------------------------------

def test_6_every_kept_set_carries_its_probes_and_each_passed():
    sets = sorted(FIXTURES.glob("*/summary.json"))
    assert sets
    for summary in sets:
        s = json.loads(summary.read_text())
        probes = s.get("probes") or {}
        assert set(probes) == {"etag stable", "listed", "if-none-match", "if-match"}, summary
        assert probes["etag stable"]["same"] and probes["listed"]["listed"] and probes["listed"]["etag_same"]
        for name, expect in (("if-none-match", "exists"), ("if-match", "changed")):
            assert probes[name]["answer"] == expect and probes[name]["etag_after_same"], (summary, name)


class IgnoresIfMatch(FakeICloud):
    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        headers = {k: v for k, v in (headers or {}).items() if k != "If-Match"}
        return super().request(method, url, headers=headers, json_body=json_body, body=body, timeout=timeout)


class IgnoresIfNoneMatch(FakeICloud):
    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        headers = {k: v for k, v in (headers or {}).items() if k != "If-None-Match"}
        return super().request(method, url, headers=headers, json_body=json_body, body=body, timeout=timeout)


class NewEtagEachRead(FakeICloud):
    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        got = super().request(method, url, headers=headers, json_body=json_body, body=body, timeout=timeout)
        if method == "GET" and got.status == 200:
            self.counter += 1
            return HttpResponse(200, {"etag": f'"read-{self.counter}"'}, got.body)
        return got


@pytest.mark.parametrize("icloud, failing", [(IgnoresIfMatch, "if-match"), (IgnoresIfNoneMatch, "if-none-match"),
                                             (NewEtagEachRead, "etag stable")])
def test_6_a_calendar_that_doesnt_honour_a_guard_fails_its_probe_and_the_run(tmp_path, icloud, failing):
    got = copy_check.run(checker(icloud()), str(tmp_path), datetime(2026, 11, 11, 15, tzinfo=timezone.utc), TZ)
    assert not got["all_ok"]
    assert any(s["step"] == failing and not s["ok"] for s in got["steps"]), got["steps"]
    assert json.loads((tmp_path / "summary.json").read_text())["probes"][failing]

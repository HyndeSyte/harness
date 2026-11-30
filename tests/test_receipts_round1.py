"""Harness 0.24.6, round 1 of its review: a receipt confirmed by reading its own event id (one retry
at the next sync, then named in the digest), one card per calendar event, Undo on a block several
Family events feed, and the window (this week and next, by the block's start) with nothing done to
a block already outside it.

The rig's clock starts Wednesday Oct 21, 2026, 9:00 in New York: this week ends Sunday Oct 25, next
week ends Sunday Nov 1 (the day the clocks go back), so the window closes at Monday Nov 2, 00:00 EST.
All names are invented.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from harness import family_gmail, meaning_live
from harness.family_gmail import week_window
from harness.net import HttpResponse
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import NY, TZ, seed, when
from test_family_gmail import g, go  # noqa: F401
from test_meaning_live import ByTitle, answer_ex, judged, make_live, ob

H = timedelta(hours=1)
KIDS = "Busy (watching kids)"
LONDON = ZoneInfo("Europe/London")


@pytest.fixture
def live(g):
    rig = make_live(g)
    rig.judge = ByTitle()
    return rig


def sitting(rig, title, start, hours=1):
    """A Family event judged to have him watching the kids, at its own time."""
    seed(rig, title, start, hours=hours)
    eid = answer_ex(rig, title, ["supervision"])
    rig.judge.by[title] = judged(ob("supervision", start, start + timedelta(hours=hours)), cites=[eid])


def receipts(rig):
    return [r["state"] for r in rig.ledger.db.execute("SELECT state FROM meaning_receipts ORDER BY id")]


def cards(rig):
    return [s for s in rig.bot.sent if s[1].startswith("Added to your Gmail")]


def fail_reads_by_id(rig, n):
    """The next n reads of one event by its id answer 503; lists still answer."""
    real, left = rig.google._one, [n]

    def one(method, uid, headers, body):
        if method == "GET" and left[0] > 0:
            left[0] -= 1
            return HttpResponse(503, {}, b"{}")
        return real(method, uid, headers, body)
    rig.google._one = one


def lagging_lists(rig):
    """Every list of Gmail leaves out the blocks written at this sync, as a list can lag a write."""
    real_insert, real_list, fresh = rig.google._insert, rig.google._list, set()

    def insert(event):
        fresh.add(event["id"])
        return real_insert(event)

    def listed(query):
        answer = real_list(query)
        import json
        page = json.loads(answer.body)
        page["items"] = [e for e in page.get("items", []) if e["id"] not in fresh]
        return HttpResponse(200, {}, json.dumps(page).encode())
    rig.google._insert, rig.google._list = insert, listed
    return fresh


# -- 1. confirmed by its own event id --------------------------------------------------------------

def test_the_write_is_confirmed_by_reading_its_own_event_id(live):
    sitting(live, "Kid sitting", when(live, days=4, hour=18))
    go(live)
    live.google.calls.clear()
    go(live)                                      # written, then read back by id
    [uid] = live.google.live()
    assert any(c[0] == "GET" and c[1].endswith(f"/events/{uid}") for c in live.google.calls)
    assert receipts(live) == ["new"] and live.live.send_receipts() == 1


def test_a_list_that_lags_the_write_does_not_lose_the_receipt(live):
    sitting(live, "Kid sitting", when(live, days=4, hour=18))
    go(live)
    fresh = lagging_lists(live)
    go(live)                                      # written; a list right after wouldn't show it
    assert len(fresh) == 1 and receipts(live) == ["new"]
    assert live.live.send_receipts() == 1


def test_a_failed_read_right_after_the_write_is_tried_once_more_at_the_next_sync(live):
    sitting(live, "Kid sitting", when(live, days=4, hour=18))
    go(live)
    fail_reads_by_id(live, 1)
    go(live)                                      # written; its read by id fails
    assert live.google.titles() == [KIDS] and receipts(live) == ["written"]
    go(live)                                      # the next sync reads it again: there
    assert receipts(live) == ["new"]
    assert live.live.send_receipts() == 1
    live.tick()
    assert len(cards(live)) == 1


def test_two_failed_reads_still_give_one_card_marked_not_confirmed(live):
    """Round 2 replaced round 1's "no card, named in the digest": a write never loses its undo."""
    start = when(live, days=4, hour=18)          # Sunday Oct 25, 6 PM
    sitting(live, "Kid sitting", start)
    go(live)
    fail_reads_by_id(live, 2)
    go(live)
    go(live)                                      # tried once more, and failed again
    assert receipts(live) == ["unconfirmed"]
    assert live.live.send_receipts() == 1
    live.tick()
    [card] = cards(live)
    assert card[1].startswith("Added to your Gmail, written but not confirmed: Busy (watching kids), Sun Oct 25,")
    go(live)
    assert live.live.digest_line() == "" and live.live.send_receipts() == 0


def test_gmail_down_at_the_read_counts_for_every_waiting_receipt(live):
    for d, name in ((3, "Kid sitting"), (4, "Pat stays over")):
        sitting(live, name, when(live, days=d, hour=18))
    go(live)
    fail_reads_by_id(live, 1)                     # the first answers 503: the rest aren't asked
    go(live)
    assert receipts(live) == ["written", "written"]
    go(live)
    assert receipts(live) == ["new", "new"] and live.live.send_receipts() == 2


# -- 2. one card per calendar event ----------------------------------------------------------------

def _row(rig, key, event_id, start, title=KIDS):
    now = rig.clock().isoformat()
    rig.ledger.db.execute(
        "INSERT INTO family_gmail(key, event_id, generation, intent, title, start, end, state, missing,"
        " created_at, updated_at) VALUES(?,?,0,'',?,?,?,'live',0,?,?)",
        (key, event_id, title, start.isoformat(), (start + H).isoformat(), now, now))
    rig.ledger.db.execute(
        "INSERT INTO meaning_receipts(id, gmail_key, title, said, start, end, features, state, action,"
        " created_at, updated_at) VALUES(?,?,?,?,?,?,'{}','new','',?,?)",
        (meaning_live.receipt_id(key, 0), key, title, "Kid sitting", start.isoformat(),
         (start + H).isoformat(), now, now))


def test_two_distinct_blocks_with_the_same_title_and_times_each_get_a_card(live):
    start = when(live, days=4, hour=18)
    _row(live, "a" * 32, "ha" + "1" * 30, start)
    _row(live, "b" * 32, "hb" + "2" * 30, start)
    assert live.live.digest_line().startswith("New on Gmail from what Family events mean: 2 blocks,")
    assert live.live.send_receipts() == 2


def test_two_family_events_feeding_one_block_write_one_block_and_one_card(live):
    start = when(live, days=4, hour=18)
    sitting(live, "Kid sitting", start)
    sitting(live, "Pat stays over", start)
    go(live)
    go(live)
    assert live.google.titles() == [KIDS]
    assert live.live.send_receipts() == 1
    live.tick()
    assert len(cards(live)) == 1


# -- 3. Undo on a block several Family events feed -------------------------------------------------

@pytest.mark.parametrize("button", ["Not mine", "Not this time"])
def test_undo_on_a_block_two_events_feed_keeps_it_off(live, button):
    start = when(live, days=4, hour=18)
    sitting(live, "Kid sitting", start)
    sitting(live, "Pat stays over", start)
    go(live)
    go(live)
    assert live.live.send_receipts() == 1
    live.tick()
    [card] = cards(live)
    live.press(card, button)
    live.tick()
    assert live.google.live() == {}
    live.google.calls.clear()
    for _ in range(3):
        go(live)
    assert live.google.live() == {} and len(live.icloud.family()) == 2
    assert not [c for c in live.google.calls if c[0] == "POST"]


def test_undo_holds_when_the_event_the_block_was_named_for_goes(live):
    start = when(live, days=4, hour=18)
    sitting(live, "Kid sitting", start)
    sitting(live, "Pat stays over", start)
    go(live)
    go(live)
    live.live.send_receipts()
    live.tick()
    live.press(cards(live)[0], "Not mine")
    live.tick()
    for path in [p for p, (_, ics) in live.icloud.family().items() if "SUMMARY:Kid" in ics]:
        live.icloud.events.pop(path)
    go(live)
    go(live)
    assert live.google.live() == {}


# -- 4. blocks already on Gmail outside the window -------------------------------------------------

def far_block(rig, monkeypatch, title="Kid sitting", days=21):
    """A block written three weeks out by an earlier version, whose window was wider."""
    start = when(rig, days=days, hour=18)
    sitting(rig, title, start)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 10)
    go(rig)
    go(rig)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 2)
    [uid] = rig.google.live()
    rig.google.calls.clear()
    return uid, start


def test_a_far_block_deleted_by_hand_is_not_written_again(live, monkeypatch):
    uid, _ = far_block(live, monkeypatch)
    live.google.events[uid]["status"] = "cancelled"
    for _ in range(3):
        go(live)
    assert live.google.live() == {} and not [c for c in live.google.calls if c[0] != "GET"]
    live.clock.t = datetime(2026, 11, 2, 8, tzinfo=NY)          # its week is next week now
    for _ in range(3):
        go(live)
    assert live.google.live() == {}


def test_a_far_block_moved_by_hand_is_not_moved_back(live, monkeypatch):
    uid, start = far_block(live, monkeypatch)
    moved = start + timedelta(hours=2)
    live.google.hand_edit(uid, start={"dateTime": moved.isoformat()},
                          end={"dateTime": (moved + H).isoformat()})
    for _ in range(3):
        go(live)
    assert not [c for c in live.google.calls if c[0] != "GET"]
    live.clock.t = datetime(2026, 11, 2, 8, tzinfo=NY)
    for _ in range(3):
        go(live)
    [v] = live.google.live().values()
    assert datetime.fromisoformat(v["start"]["dateTime"]) == moved


def test_a_far_block_whose_source_is_cancelled_stays_until_inside_the_window(live, monkeypatch):
    uid, _ = far_block(live, monkeypatch)
    for path in list(live.icloud.family()):
        live.icloud.events.pop(path)
    seed(live, "Lunch", when(live, days=2, hour=12))              # Family still reads as not empty
    live.judge.by["Lunch"] = judged()
    for _ in range(3):
        go(live)
    assert uid in live.google.live() and not [c for c in live.google.calls if c[0] != "GET"]
    live.clock.t = datetime(2026, 11, 2, 8, tzinfo=NY)           # inside now: reconciled, taken off
    seed(live, "Lunch", when(live, days=2, hour=12))
    for _ in range(3):
        go(live)
    assert uid not in live.google.live()


def move_source(rig, title, old, new):
    """His edit of the Family event's time on his phone: same event (uid), new start."""
    fmt = "%Y%m%dT%H%M%SZ"
    [path] = [p for p, (_, ics) in rig.icloud.family().items() if f"SUMMARY:{title}" in ics]
    utc = ZoneInfo("UTC")
    ics = rig.icloud.events[path][1]
    ics = ics.replace(f"DTSTART:{old.astimezone(utc):{fmt}}", f"DTSTART:{new.astimezone(utc):{fmt}}")
    ics = ics.replace(f"DTEND:{(old + H).astimezone(utc):{fmt}}", f"DTEND:{(new + H).astimezone(utc):{fmt}}")
    rig.icloud.seed(path, ics)
    eid = answer_ex(rig, title, ["supervision"])
    rig.judge.by[title] = judged(ob("supervision", new, new + H), cites=[eid])


def test_a_source_moved_into_the_window_gives_one_block_there(live, monkeypatch):
    """Round 2: the far block, untouched, comes off and the new one is written (test_receipts_round2)."""
    uid, start = far_block(live, monkeypatch)
    near = when(live, days=6, hour=18)
    move_source(live, "Kid sitting", start, near)
    for _ in range(3):
        go(live)
    starts = [datetime.fromisoformat(v["start"]["dateTime"]) for v in live.google.live().values()]
    assert starts == [near] and uid not in live.google.live()


def test_a_source_moved_out_of_the_window_keeps_its_block_and_writes_nothing_far(live):
    near = when(live, days=6, hour=18)
    sitting(live, "Kid sitting", near)
    seed(live, "Lunch", when(live, days=2, hour=12))
    live.judge.by["Lunch"] = judged()
    go(live)
    go(live)
    assert len(live.google.live()) == 1
    before = dict(live.google.live())
    move_source(live, "Kid sitting", near, when(live, days=20, hour=18))
    for _ in range(3):
        go(live)
    assert live.google.live() == before                          # round 2: left exactly as it is


# -- 5. the window ---------------------------------------------------------------------------------

def test_the_window_on_a_sunday_is_this_week_and_next():
    sunday = datetime(2026, 10, 25, 20, tzinfo=NY)
    assert week_window(sunday, TZ) == (datetime(2026, 10, 19, tzinfo=NY), datetime(2026, 11, 2, tzinfo=NY))
    assert week_window(sunday + timedelta(hours=4), TZ)[0] == datetime(2026, 10, 26, tzinfo=NY)


def test_a_run_on_sunday_writes_through_next_sunday(live):
    live.clock.t = datetime(2026, 10, 25, 9, tzinfo=NY)          # Sunday
    sitting(live, "Kid sitting", datetime(2026, 11, 1, 18, tzinfo=NY))
    sitting(live, "Pat stays over", datetime(2026, 11, 2, 18, tzinfo=NY))
    go(live)
    go(live)
    [v] = live.google.live().values()
    assert datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY).date().isoformat() == "2026-11-01"


def test_a_block_crossing_next_sundays_midnight_is_inside_and_one_starting_at_it_is_not(live):
    sitting(live, "Kid sitting", datetime(2026, 11, 1, 23, 30, tzinfo=NY))
    sitting(live, "Pat stays over", datetime(2026, 11, 2, 0, 0, tzinfo=NY))
    go(live)
    go(live)
    [v] = live.google.live().values()
    assert datetime.fromisoformat(v["start"]["dateTime"]) == datetime(2026, 11, 1, 23, 30, tzinfo=NY)


def test_the_window_across_the_clocks_going_back(live):
    # Sunday Nov 1 is 25 hours long in New York; its 11 PM is 04:00 UTC Monday, inside.
    late = datetime(2026, 11, 1, 23, 0, tzinfo=NY)
    assert late.utcoffset() == timedelta(hours=-5)
    sitting(live, "Kid sitting", late)
    sitting(live, "Pat stays over", datetime(2026, 11, 2, 0, 30, tzinfo=NY))
    go(live)
    go(live)
    assert len(live.google.live()) == 1
    assert week_window(datetime(2026, 10, 28, tzinfo=NY), TZ)[1].utcoffset() == timedelta(hours=-5)


def test_a_source_in_another_time_zone_is_windowed_by_his(live):
    # Monday Nov 2, 4:00 AM in London is Sunday Nov 1, 11 PM in New York: inside.
    # Sunday Nov 1, 11:30 PM in Los Angeles is Monday Nov 2, 2:30 AM in New York: outside.
    inside = datetime(2026, 11, 2, 4, 0, tzinfo=LONDON)
    outside = datetime(2026, 11, 1, 23, 30, tzinfo=ZoneInfo("America/Los_Angeles"))
    for title, start, zone in (("Kid sitting", inside, "Europe/London"),
                               ("Pat stays over", outside, "America/Los_Angeles")):
        local = start.replace(tzinfo=None)
        uid = f"tz-{abs(hash(title))}"
        live.icloud.seed(f"{FAMILY_PATH}{uid}.ics", "\r\n".join([
            "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", f"UID:{uid}", "DTSTAMP:20261001T000000Z",
            f"DTSTART;TZID={zone}:{local:%Y%m%dT%H%M%S}", f"DTEND;TZID={zone}:{local + H:%Y%m%dT%H%M%S}",
            f"SUMMARY:{title}", "END:VEVENT", "END:VCALENDAR"]) + "\r\n")
        eid = answer_ex(live, title, ["supervision"])
        live.judge.by[title] = judged(ob("supervision", start, start + H), cites=[eid])
    go(live)
    go(live)
    [v] = live.google.live().values()
    assert datetime.fromisoformat(v["start"]["dateTime"]) == inside


# -- 6. a block written at an afternoon sync ---------------------------------------------------------

def test_a_block_written_in_the_afternoon_gets_its_card_with_the_next_morning_digest_once(live):
    live.clock.t = datetime(2026, 10, 21, 7, tzinfo=NY)
    assert live.live.send_receipts() == 0                         # this morning's receipts went out
    live.clock.t = datetime(2026, 10, 21, 15, tzinfo=NY)          # the afternoon sync writes it
    sitting(live, "Kid sitting", when(live, days=3, hour=18))
    go(live)
    go(live)
    assert len(live.google.live()) == 1
    live.clock.t = datetime(2026, 10, 22, 7, tzinfo=NY)           # the next morning
    assert live.live.digest_line().startswith("New on Gmail from what Family events mean: 1 block,")
    assert live.live.send_receipts() == 1
    live.tick()
    assert len(cards(live)) == 1
    live.clock.t = datetime(2026, 10, 23, 7, tzinfo=NY)
    go(live)
    assert live.live.digest_line() == "" and live.live.send_receipts() == 0
    live.tick()
    assert len(cards(live)) == 1


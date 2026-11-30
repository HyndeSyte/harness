"""Harness 0.24.6, round 2 of its review: one card per block even across a send whose answer was lost, a
write that never loses its undo, cards over the cap carried to the next mornings, hand edits never undone,
a source moved across the window's edge giving one block, and Undo scoped to its block.

The rig's clock starts Wednesday Oct 21, 2026, 9:00 in New York: the window (this week and next) ends
at the end of Sunday Nov 1. All names are invented.
"""
from datetime import datetime, timedelta

import pytest

from harness import meaning_live
from harness.chat import ChatError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import NY, seed, when
from test_family_gmail import g, go  # noqa: F401
from test_meaning_live import ByTitle, _at_read_by_id, labels, make_live
from test_receipts_round1 import (H, KIDS, cards, fail_reads_by_id, far_block, move_source, receipts,
                                  sitting)


@pytest.fixture
def live(g):
    rig = make_live(g)
    rig.judge = ByTitle()
    return rig


def rows(rig):
    return {r["key"]: r for r in rig.ledger.db.execute("SELECT * FROM family_gmail")}


def writes(rig):
    return [c for c in rig.google.calls if c[0] != "GET"]


# -- 1. one card per block, even across a send whose answer was lost --------------------------------

def link_like(rig):
    """The chat as Cain's link is: it remembers each operation it did and answers a repeat of it with
    what it did then (link/auth.ts). The first card it takes, it takes and then the answer is lost."""
    real, done, lost = rig.bot.send_message, {}, [True]

    def send(chat_id, text, buttons=None, **kw):
        op = kw.get("op")
        if op is not None and op in done:
            return done[op]
        mid = real(chat_id, text, buttons, **kw)
        if op is not None:
            done[op] = mid
        if lost[0] and text.startswith("Added to your Gmail"):
            lost[0] = False
            raise ChatError(0, "timed out")
        return mid
    rig.bot.send_message = send
    return done


def test_a_card_the_chat_took_whose_answer_was_lost_is_one_card(live):
    sitting(live, "Kid sitting", when(live, days=4, hour=18))
    go(live)
    go(live)
    link_like(live)
    tables = ("meta", "meaning_receipts", "outbox", "choices")
    before = {t: [tuple(r) for r in live.ledger.db.execute(f"SELECT * FROM {t}")] for t in tables}
    assert live.live.send_receipts() == 1
    live.tick()                                    # the chat takes it; the answer is lost
    assert len(cards(live)) == 1
    live.clock.advance(minutes=30)
    live.tick()                                    # the retry: the same operation, so no second card
    assert len(cards(live)) == 1
    # Harness's records go back to before the send (a restore): the card is made and sent again, under
    # its calendar event's own key, and the link answers it with the card it already sent.
    for t in tables:
        live.ledger.db.execute(f"DELETE FROM {t}")
        for r in before[t]:
            live.ledger.db.execute(f"INSERT INTO {t} VALUES({','.join('?' * len(r))})", r)
    live.clock.advance(minutes=30)
    assert live.live.send_receipts() == 1
    live.tick()
    live.clock.advance(minutes=30)
    live.tick()
    assert len(cards(live)) == 1
    [uid] = live.google.live()
    assert f"receipt-{uid}" in live.bot.ops


def test_the_outbox_never_sends_twice_under_one_key(live):
    live.ledger.enqueue(chat_id=1, kind="reply", text="Added to your Gmail: one.", op="receipt-x")
    live.tick()
    live.ledger.enqueue(chat_id=1, kind="reply", text="Added to your Gmail: one, again.", op="receipt-x")
    live.tick()
    assert [s[1] for s in live.bot.sent if s[1].startswith("Added")] == ["Added to your Gmail: one."]
    assert live.ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE state='queued'").fetchone()[0] == 0


def test_one_card_per_calendar_event_across_mornings(live):
    sitting(live, "Kid sitting", when(live, days=4, hour=18))
    go(live)
    go(live)
    assert live.live.send_receipts() == 1
    live.tick()
    live.ledger.db.execute("UPDATE meaning_receipts SET state='new'")      # told again, somehow
    live.clock.advance(days=1)
    assert live.live.send_receipts() == 0
    live.tick()
    assert len(cards(live)) == 1


# -- 2. a successful write never loses its undo -------------------------------------------------------

def test_two_failed_reads_still_give_a_card_marked_not_confirmed_with_working_buttons(live):
    start = when(live, days=4, hour=18)
    sitting(live, "Kid sitting", start)
    go(live)
    fail_reads_by_id(live, 2)
    go(live)                                       # written; the read right after fails
    go(live)                                       # and its one retry
    assert receipts(live) == ["unconfirmed"]
    assert live.live.send_receipts() == 1
    live.tick()
    [card] = cards(live)
    assert card[1].startswith("Added to your Gmail, written but not confirmed: Busy (watching kids), Sun Oct 25,")
    assert labels(card[2]) == ["Not mine", "Wrong time", "Not this time"]
    live.press(card, "Not this time")
    live.tick()
    assert live.google.live() == {}


def test_a_block_read_back_cancelled_gets_no_card(live):
    sitting(live, "Kid sitting", when(live, days=4, hour=18))
    go(live)

    def cancel():
        [uid] = live.google.live()
        live.google.events[uid]["status"] = "cancelled"
    _at_read_by_id(live, cancel)
    go(live)
    assert receipts(live) == ["past"]
    go(live)
    assert live.live.send_receipts() == 0 and cards(live) == []


def test_a_block_changed_by_hand_before_it_was_confirmed_gets_no_card_and_is_left_alone(live):
    start = when(live, days=4, hour=18)
    sitting(live, "Kid sitting", start)
    go(live)
    later = start + 2 * H

    def edit():
        [uid] = live.google.live()
        live.google.hand_edit(uid, start={"dateTime": later.isoformat()}, end={"dateTime": (later + H).isoformat()})
    _at_read_by_id(live, edit)
    go(live)
    assert receipts(live) == ["past"]
    assert [r["state"] for r in rows(live).values()] == ["hands_off"]
    live.google.calls.clear()
    for _ in range(3):
        go(live)
    [v] = live.google.live().values()
    assert datetime.fromisoformat(v["start"]["dateTime"]) == later and writes(live) == []
    assert live.live.send_receipts() == 0


# -- 3. cards over the cap are carried, not dropped ---------------------------------------------------

def test_seven_blocks_over_an_afternoon_and_a_morning_sync_get_one_card_each(live):
    live.clock.t = datetime(2026, 10, 21, 7, tzinfo=NY)
    assert live.live.send_receipts() == 0                        # this morning's went out
    live.clock.t = datetime(2026, 10, 21, 15, tzinfo=NY)         # the afternoon sync
    for d in range(3, 7):
        sitting(live, f"Sit {d}", when(live, days=d, hour=18))
    go(live)
    go(live)
    live.clock.t = datetime(2026, 10, 22, 6, tzinfo=NY)          # the morning sync, before the digest
    for d in range(7, 10):
        sitting(live, f"Sit {d}", when(live, days=d - 1, hour=19))
    go(live)
    go(live)
    assert len(live.google.live()) == 7
    live.clock.t = datetime(2026, 10, 22, 7, tzinfo=NY)
    line = live.live.digest_line()
    assert line.startswith("New on Gmail from what Family events mean: 5 blocks, each on its own card (with the "
                           "next mornings' cards: ")
    assert live.live.send_receipts() == 5
    live.tick()
    live.clock.t = datetime(2026, 10, 23, 6, tzinfo=NY)
    go(live)
    live.clock.t = datetime(2026, 10, 23, 7, tzinfo=NY)
    assert live.live.digest_line().startswith("New on Gmail from what Family events mean: 2 blocks,")
    assert live.live.send_receipts() == 2
    live.tick()
    assert len(cards(live)) == 7 and len({c[1] for c in cards(live)}) == 7
    live.clock.t = datetime(2026, 10, 24, 7, tzinfo=NY)
    go(live)
    assert live.live.send_receipts() == 0


def test_a_carried_card_no_longer_valid_is_dropped(live):
    for d in range(3, 10):
        sitting(live, f"Sit {d}", when(live, days=d, hour=18))
    go(live)
    go(live)
    assert live.live.send_receipts() == 5
    live.tick()
    carried = sorted((r["start"], r["gmail_key"]) for r in live.ledger.db.execute(
        "SELECT * FROM meaning_receipts WHERE state='new'"))
    assert len(carried) == 2
    gone = rows(live)[carried[0][1]]["event_id"]
    live.google.events[gone]["status"] = "cancelled"            # he deleted one of them by hand
    live.clock.advance(days=1)
    for _ in range(3):
        go(live)                                                  # the morning's digest goes with these
    live.live.send_receipts()
    live.tick()
    assert len(cards(live)) == 6
    assert live.ledger.get_meta(meaning_live.CARD_FOR + gone) is None


# -- 4. hand edits are never undone ---------------------------------------------------------------------

def test_a_block_dragged_past_next_sunday_by_hand_stays_there_and_gets_no_second_block(live):
    start = when(live, days=4, hour=18)
    sitting(live, "Kid sitting", start)
    go(live)
    go(live)
    [uid] = live.google.live()
    far = when(live, days=20, hour=18)
    live.google.hand_edit(uid, start={"dateTime": far.isoformat()}, end={"dateTime": (far + H).isoformat()})
    live.google.calls.clear()
    for _ in range(3):
        go(live)
    live.clock.t = datetime(2026, 11, 9, 8, tzinfo=NY)          # its new day is inside the window now
    seed(live, "Kid sitting", start)                             # still on Family
    for _ in range(3):
        go(live)
    assert list(live.google.live()) == [uid] and writes(live) == []
    assert datetime.fromisoformat(live.google.live()[uid]["start"]["dateTime"]) == far


def test_a_block_deleted_by_hand_inside_the_window_is_never_written_again(live):
    sitting(live, "Kid sitting", when(live, days=4, hour=18))
    go(live)
    go(live)
    [uid] = live.google.live()
    live.google.events[uid]["status"] = "cancelled"
    live.google.calls.clear()
    for _ in range(4):
        go(live)
    assert live.google.live() == {} and not [c for c in writes(live) if c[0] == "POST"]


# -- 5. a source moved across the window's edge gives one block -----------------------------------------

def test_a_source_moved_into_the_window_takes_the_untouched_far_block_off_and_writes_the_new_one(live, monkeypatch):
    uid, start = far_block(live, monkeypatch)
    near = when(live, days=6, hour=18)
    move_source(live, "Kid sitting", start, near)
    for _ in range(3):
        go(live)
    [(new, v)] = live.google.live().items()
    assert new != uid and datetime.fromisoformat(v["start"]["dateTime"]) == near
    assert live.google.events[uid]["status"] == "cancelled"
    assert not [c for c in writes(live) if c[0] in ("PUT", "PATCH")]   # never moved in


def test_a_far_block_he_edited_stays_when_its_source_moves_into_the_window(live, monkeypatch):
    uid, start = far_block(live, monkeypatch)
    live.google.hand_edit(uid, summary="Busy (my own plan)")
    move_source(live, "Kid sitting", start, when(live, days=6, hour=18))
    for _ in range(3):
        go(live)
    assert list(live.google.live()) == [uid] and writes(live) == []


def test_a_source_moved_out_of_the_window_leaves_its_block_as_it_is(live):
    near = when(live, days=6, hour=18)
    sitting(live, "Kid sitting", near)
    seed(live, "Lunch", when(live, days=2, hour=12))
    live.judge.by["Lunch"] = meaning_live_judged()
    go(live)
    go(live)
    before = dict(live.google.live())
    live.google.calls.clear()
    move_source(live, "Kid sitting", near, when(live, days=20, hour=18))
    for _ in range(3):
        go(live)
    assert live.google.live() == before and writes(live) == []


def meaning_live_judged():
    from test_meaning_live import judged
    return judged()


# -- 6. Undo scope --------------------------------------------------------------------------------------

def _merged(rig):
    start = when(rig, days=4, hour=18)                           # Sunday Oct 25
    sitting(rig, "Kid sitting", start)
    sitting(rig, "Pat stays over", start)
    go(rig)
    go(rig)
    assert rig.google.titles() == [KIDS]
    assert rig.live.send_receipts() == 1
    rig.tick()
    return start


def undo_words(rig):
    return sorted(r["words"] for r in rig.ledger.db.execute(
        "SELECT words FROM meaning_examples WHERE source='undo' AND types='[]'"))


@pytest.mark.parametrize("moved", ["Pat stays over", "Kid sitting"])
def test_not_this_time_holds_only_for_that_block_and_its_times(live, moved):
    start = _merged(live)
    live.press(cards(live)[0], "Not this time")
    live.tick()
    for _ in range(2):
        go(live)
    assert live.google.live() == {} and undo_words(live) == []
    monday = start + timedelta(days=1)
    move_source(live, moved, start, monday)                       # it now leads to another block
    for _ in range(3):
        go(live)
    [v] = live.google.live().values()
    assert datetime.fromisoformat(v["start"]["dateTime"]) == monday   # that one is written; Sunday stays off


@pytest.mark.parametrize("moved", ["Pat stays over", "Kid sitting"])
def test_a_source_of_a_shared_block_moving_away_gets_its_own_block_and_the_other_keeps_it(live, moved):
    start = _merged(live)
    [uid] = live.google.live()
    monday = start + timedelta(days=1)
    move_source(live, moved, start, monday)
    for _ in range(3):
        go(live)
    got = {u: datetime.fromisoformat(v["start"]["dateTime"]) for u, v in live.google.live().items()}
    assert got[uid] == start and sorted(got.values()) == [start, monday]


def test_not_mine_holds_the_kind_for_every_source_and_another_block_stays(live):
    start = when(live, days=4, hour=18)                           # Sunday Oct 25
    monday = start + timedelta(days=1)
    sitting(live, "Kid sitting", start)
    sitting(live, "Pat stays over", start)
    sitting(live, "Gran visits", monday)                          # a block of its own
    go(live)
    go(live)
    assert live.live.send_receipts() == 2
    live.tick()
    [other] = [u for u, v in live.google.live().items() if datetime.fromisoformat(v["start"]["dateTime"]) == monday]
    [sunday] = [c for c in cards(live) if "Sun Oct 25" in c[1]]
    live.press(sunday, "Not mine")
    live.tick()
    assert undo_words(live) == ["kid sitting", "over pat stays"]  # the kind of each event that led to it
    for _ in range(2):
        go(live)
    assert list(live.google.live()) == [other]
    move_source(live, "Pat stays over", start, monday)            # Pat now leads where Gran's block is
    for _ in range(3):
        go(live)
    assert list(live.google.live()) == [other]                    # that block stays, Sunday stays off


# -- 7. receipts written at any sync go with the next morning's digest ----------------------------------

def test_a_block_written_overnight_and_confirmed_by_its_retry_goes_with_that_mornings_digest(live):
    live.clock.t = datetime(2026, 10, 21, 7, tzinfo=NY)
    assert live.live.send_receipts() == 0
    live.clock.t = datetime(2026, 10, 21, 23, tzinfo=NY)
    sitting(live, "Kid sitting", when(live, days=3, hour=18))
    go(live)
    fail_reads_by_id(live, 1)
    go(live)                                                     # written; the read right after fails
    assert receipts(live) == ["written"]
    live.clock.t = datetime(2026, 10, 22, 3, tzinfo=NY)
    go(live)                                                     # the retry finds it
    assert receipts(live) == ["new"]
    live.clock.t = datetime(2026, 10, 22, 7, tzinfo=NY)
    assert live.live.send_receipts() == 1
    live.tick()
    assert len(cards(live)) == 1
    assert meaning_live.MAX_RECEIPTS == 5

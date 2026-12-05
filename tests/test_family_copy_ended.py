"""0.26.3: a Gmail event already over today, removed at his word, takes Harness's own Family copy with it.

Only the paired removal, and only when the Gmail event is in the very read the request is planned from. The copy
goes only while its record is still "done" and still the same copy; Undo puts it back only while its record is
still this change's "asked_off". A Family-only request for such a copy stays refused. All names are invented.
"""
from datetime import date, datetime, timezone

from harness import caldav
from harness.ledger import iso
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from test_plain_commands import (COPY_TITLE, GMAIL, PT_ID, PT_TITLE, TZ, at, ask, change, copier, follow,  # noqa: F401
                                 m, plain_prompt)

EVENING = datetime(2026, 11, 11, 22, 44, tzinfo=timezone.utc)      # 5:44 PM there: PT (12 to 1) is over
REMOVE_PT = change("gmail", "remove", "PT")


def over(m):
    """The evening: PT is over, and the copy's own sync has frozen its copy ("done")."""
    m.clock.t = EVENING
    follow(m, copier(m))
    assert m.row("family_copies", m.copy_key)["state"] == "done"


def through(m, out):
    if out.get("status", "executed") != "executed":       # no status yet: it went, and a read is settling it
        m.tap("Approve")


def gmail_gone(m, uid=PT_ID):
    return uid not in m.gmail.events or m.gmail.events[uid].get("status") == "cancelled"


def state(m):
    return m.row("family_copies", m.copy_key)["state"]


def said(m, out):
    return " ".join(m.seen()) + " " + (out.get("said") or "")


def test_source_in_the_read_one_card_names_both_and_both_go(m):
    over(m)
    before = len(m.seen())
    out = m.tells("This is a reminder that your PT visit today was cancelled", ask(REMOVE_PT))
    assert out["status"] == "waiting for his tap"
    cards = [s for s in m.seen()[before:]]
    assert len(cards) == 1 and "Take off today's 12:00 PT (Gmail and Family)" in cards[0]
    assert gmail_gone(m) is False and m.copy_path in m.icloud.events
    m.tap("Approve")
    assert gmail_gone(m)
    assert m.copy_path not in m.icloud.events
    assert state(m) == "asked_off"
    receipt = m.seen()[-1]
    assert receipt.startswith("Done.") and "Took off today's 12:00 PT (Gmail and Family)" in receipt
    assert "left" not in receipt


def test_said_straight_out_it_goes_without_a_card_and_takes_both(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "asked_off"
    assert "(Gmail and Family)" in m.seen()[-1]


def test_source_not_in_the_read_is_gmail_only_as_before(m):
    over(m)
    # The Gmail event the copy was made from is gone; another PT, a different event, is there at that time.
    ev = dict(m.gmail.events.pop(PT_ID), id="ptother20261111", iCalUID="ptother20261111@google.com")
    m.gmail.events["ptother20261111"] = ev
    out = m.tells("PT today was cancelled, take it off", ask(change("gmail", "remove", PT_TITLE)))
    text = said(m, out)
    assert "(Gmail and Family)" not in text
    through(m, out)
    assert gmail_gone(m, "ptother20261111")
    assert m.copy_path in m.icloud.events and state(m) == "done"
    receipt = m.seen()[-1]
    assert "(Gmail)" in receipt and "Family" not in receipt.split("(Gmail)")[0]


def flip_during_gmail_removal(m, to):
    """The copy's record moves on after the run's plan, while the Gmail removal is going out."""
    real = m.cc._gmail_drop

    def drop(*a, **kw):
        out = real(*a, **kw)
        with m.ledger.tx() as db:
            db.execute("UPDATE family_copies SET state=? WHERE key=?", (to, m.copy_key))
        return out
    m.cc._gmail_drop = drop


def test_record_moved_on_before_the_family_delete_leaves_family_and_says_so(m):
    over(m)
    flip_during_gmail_removal(m, "live")
    out = m.tells("PT today was cancelled, take it off", ask(REMOVE_PT))
    through(m, out)
    assert gmail_gone(m)
    assert m.copy_path in m.icloud.events                    # no delete went to Family
    assert state(m) == "live"                                # never moved to asked_off from anything but done
    receipt = m.seen()[-1]
    assert receipt.startswith("Done")
    assert "(Gmail)" in receipt and "(Gmail and Family)" not in receipt
    assert "I left the Family copy" in receipt and "because it changed" in receipt


def test_a_copy_replaced_by_a_new_one_is_left_too(m):
    over(m)
    real = m.cc._gmail_drop

    def drop(*a, **kw):                                      # same record, a different copy (a new uid)
        out = real(*a, **kw)
        with m.ledger.tx() as db:
            db.execute("UPDATE family_copies SET uid='hx-another' WHERE key=?", (m.copy_key,))
        return out
    m.cc._gmail_drop = drop
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"
    assert "I left the Family copy" in m.seen()[-1]


def test_undo_after_a_paired_removal_puts_both_back_and_the_record_to_done(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert state(m) == "asked_off"
    m.tap("Undo")
    assert not gmail_gone(m)
    assert m.copy_path in m.icloud.events
    assert state(m) == "done"
    assert m.seen()[-1].startswith("Undone.")


def test_undo_when_the_record_moved_on_puts_back_gmail_only_and_says_so(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    c = copier(m)
    c._let_go({})                                    # a whole read without the Gmail event: asked_off moves on
    assert state(m) == "cancelled"
    m.tap("Undo")
    assert not gmail_gone(m)
    assert m.copy_path not in m.icloud.events
    assert state(m) == "cancelled"
    words = m.seen()[-1]
    assert "Gmail only" in words and "Only your Gmail event was put back" in words
    assert "back the way it was" not in words


def test_a_family_only_request_for_an_ended_copy_is_refused_and_nothing_is_written(m):
    over(m)
    gmail_before = dict(m.gmail.events[PT_ID])
    family_before = dict(m.icloud.events)
    out = m.tells("take the Family copy of PT off", ask(change("family", "remove", COPY_TITLE)))
    text = said(m, out)
    assert "remove the Gmail event, or delete the copy by hand in the calendar app" in text
    assert "the copy follows its Gmail event" in text.lower() or "The copy follows its Gmail event" in text
    assert "Change the event on Gmail" not in text
    assert not any(c["label"] == "Approve" for cid in m.link.cards for r in m.link.cards[cid]["rows"]
                   for c in r["components"])
    assert m.gmail.events[PT_ID] == gmail_before
    assert m.icloud.events == family_before and state(m) == "done"


def test_a_hand_made_family_event_at_the_same_time_is_never_touched(m):
    over(m)
    hand_path = FAMILY_PATH + "his-own-pt.ics"
    m.icloud.seed(hand_path, caldav.build_copy_ics("his-own-pt", COPY_TITLE, at(12), at(13), m.clock()))
    gmail, family = m.cc._fold(m.cc._read("gmail", [date(2026, 11, 11)])[0]
                               + m.cc._read("family", [date(2026, 11, 11)])[0], True)
    hand = next(f for f in family if f.series == "his-own-pt")
    assert not hand.copy_of and not hand.ended
    assert [x.series for g in gmail for x in g.copies] == [m.copy_uid]
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m) and m.copy_path not in m.icloud.events
    assert hand_path in m.icloud.events


def test_a_hand_taken_copy_marked_done_is_never_linked(m):
    over(m)
    del m.icloud.events[m.copy_path]
    hand_path = FAMILY_PATH + "his-own-pt.ics"
    m.icloud.seed(hand_path, caldav.build_copy_ics("his-own-pt", COPY_TITLE, at(12), at(13), m.clock()))
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET uid='his-own-pt', href=?, hand=1 WHERE key=?", (hand_path, m.copy_key))
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m) and hand_path in m.icloud.events and state(m) == "done"


def test_a_move_of_an_event_already_over_is_as_today_and_never_touches_its_copy(m):
    over(m)
    out = m.tells("PT today was really 2 to 3", ask(change("gmail", "move", "PT", start="2026-11-11T14:00:00-05:00",
                                                          end="2026-11-11T15:00:00-05:00")))
    # As on main: the frozen copy is its own event for a move, so "PT" is asked about, and nothing is written.
    assert out["status"] == "needs_clarification" and "Which one?" in out["said"]
    assert m.gmail_times(PT_ID) == ("12:00", "13:00")
    assert m.copy_times() == ("12:00", "13:00") and state(m) == "done"


def test_the_ended_check_survives_a_restart(m):
    over(m)
    g = next(f for f in m.cc._pool("gmail", [date(2026, 11, 11)], ended=True)[0] if f.calendar == "gmail")
    step = m.cc._copy_remove(g.copies[0])
    assert step.spec["ended"]["key"] == m.copy_key and step.rows[0]["was"] == {"state": "done"}
    rec = {"spec": step.spec, "what": step.what, "rows": step.rows, "removed": []}
    again = m.cc._rebuild(rec)
    assert again.spec.get("ended") == step.spec["ended"]
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET state='live', updated_at=? WHERE key=?", (iso(m.clock()), m.copy_key))
    from harness.calendar_change import COPY_LEFT, Stopped
    try:
        again.run()
    except Stopped as s:
        assert s.kind == COPY_LEFT
    else:
        raise AssertionError("the copy was taken off after its record moved on")
    assert m.copy_path in m.icloud.events


def test_without_the_flag_an_ended_copy_is_on_its_own_as_before(m):
    over(m)
    first, _, _, _ = m.cc._pool("gmail", [date(2026, 11, 11)])
    g = next(f for f in first if f.calendar == "gmail")
    assert not g.copies
    assert any(f.copy_of == m.copy_key and f.ended for f in first)


def later(m, minutes=1):
    m.clock.advance(minutes=minutes)
    m.days_done()
    m.c.tick()


def test_an_unanswered_family_delete_moves_the_record_only_once_a_read_confirms_it(m):
    over(m)
    real_remove = m.client.remove_at

    def lost(*a, **kw):
        real_remove(*a, **kw)
        return caldav.Outcome("unknown")             # it went; the answer didn't
    m.client.remove_at = lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.client.remove_at = real_remove
    assert m.copy_path not in m.icloud.events
    assert state(m) == "done"                        # not confirmed yet: the record waits
    later(m)
    assert state(m) == "asked_off"
    assert "(Gmail and Family)" in m.seen()[-1]


def test_a_gmail_answer_lost_then_the_record_moved_on_leaves_family_on_the_retry(m):
    over(m)
    real = m.gmail.drop

    def lost(address, uid, etag):
        real(address, uid, etag)
        return caldav.Outcome("unknown")
    m.gmail.drop = lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.gmail.drop = real
    assert m.copy_path in m.icloud.events            # the copy waits for the read that settles Gmail
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET state='live' WHERE key=?", (m.copy_key,))
    later(m)
    assert gmail_gone(m)
    assert m.copy_path in m.icloud.events and state(m) == "live"
    receipt = m.seen()[-1]
    assert receipt.startswith("Done") and "I left the Family copy" in receipt
    assert "(Gmail and Family)" not in receipt and "put it back" not in receipt

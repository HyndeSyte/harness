"""0.26.3: a Gmail event already over today, removed at his word, takes Harness's own Family copy with it.

Only the paired removal, and only when the Gmail event is in the very read the request is planned from. The copy
goes only while its record is still "done" and still the same copy; Undo puts it back only while its record is
still this change's "asked_off". A Family-only request for such a copy stays refused. All names are invented.
"""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from harness import caldav
from harness.ledger import iso
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from test_plain_commands import (COPY_TITLE, GMAIL, NY, PT_ID, PT_TITLE, TZ, at, ask, change, copier,  # noqa: F401
                                 follow, m, plain_prompt)

EVENING = at(17, 44).astimezone(timezone.utc)                     # 5:44 PM there: PT (12 to 1) is over
TODAY = at(0).date()                                              # the fixture's day, never written out
NEXT_DAY = timedelta(days=1)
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
    ev = dict(m.gmail.events.pop(PT_ID), id="ptother", iCalUID="ptother@google.com")
    m.gmail.events["ptother"] = ev
    out = m.tells("PT today was cancelled, take it off", ask(change("gmail", "remove", PT_TITLE)))
    text = said(m, out)
    assert "(Gmail and Family)" not in text
    through(m, out)
    assert gmail_gone(m, "ptother")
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
    gmail, family = m.cc._fold(m.cc._read("gmail", [TODAY])[0]
                               + m.cc._read("family", [TODAY])[0], True)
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
    out = m.tells("PT today was really 2 to 3", ask(change("gmail", "move", "PT", start=at(14).isoformat(),
                                                          end=at(15).isoformat())))
    # As on main: the frozen copy is its own event for a move, so "PT" is asked about, and nothing is written.
    assert out["status"] == "needs_clarification" and "Which one?" in out["said"]
    assert m.gmail_times(PT_ID) == ("12:00", "13:00")
    assert m.copy_times() == ("12:00", "13:00") and state(m) == "done"


def test_the_ended_check_survives_a_restart(m):
    over(m)
    g = next(f for f in m.cc._pool("gmail", [TODAY], ended=True)[0] if f.calendar == "gmail")
    step = m.cc._copy_remove(g.copies[0])
    assert step.spec["ended"]["key"] == m.copy_key and step.rows[0]["was"] == {"state": "done"}
    rec = {"spec": step.spec, "what": step.what, "rows": step.rows, "removed": []}
    again = m.cc._rebuild(rec)
    assert again.spec.get("ended") == step.spec["ended"]
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET state='live' WHERE key=?", (m.copy_key,))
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
    first, _, _, _ = m.cc._pool("gmail", [TODAY])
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


# -- review round 1 ------------------------------------------------------------------------------------------------
from harness.calendar_change import ENDED_COPY_NOT_BACK, ENDED_ROW_KEPT_UNDO, _ended_row_kept  # noqa: E402

ROW_KEPT = _ended_row_kept(COPY_TITLE)                     # the record-moved sentence, naming the copy

LEFT = "I left the Family copy"


def card_then(m, between):
    """A card at the evening, something happening before his tap, then his Approve."""
    out = m.tells("This is a reminder that your PT visit today was cancelled", ask(REMOVE_PT))
    assert out["status"] == "waiting for his tap" and "(Gmail and Family)" in m.seen()[-1]
    between()
    m.tap("Approve")
    return m.seen()[-1]


def during_gmail_removal(m, what):
    """Something happens after the run planned the change, while its Gmail removal is going out."""
    real = m.cc._gmail_drop

    def drop(*a, **kw):
        out = real(*a, **kw)
        what()
        return out
    m.cc._gmail_drop = drop


def test_fix1_a_different_event_at_the_same_href_after_planning_is_left(m):
    over(m)
    other = caldav.build_copy_ics("someone-elses-event", COPY_TITLE, at(12), at(13), m.clock())
    during_gmail_removal(m, lambda: m.icloud.seed(m.copy_path, other))
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m)
    assert m.icloud.events[m.copy_path][1] == other          # the other event is untouched
    assert state(m) == "done"                                # its record still names the planned copy
    receipt = m.seen()[-1]
    assert receipt.count(LEFT) == 1 and "because it changed" in receipt and "(Gmail and Family)" not in receipt


def test_fix1_the_copy_edited_in_the_calendar_app_after_planning_is_left(m):
    over(m)
    during_gmail_removal(m, lambda: m.icloud.human_edit(m.copy_path, "SUMMARY:", "SUMMARY:Edited "))
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m)
    assert m.copy_path in m.icloud.events and "Edited" in m.icloud.events[m.copy_path][1]
    assert state(m) == "done"
    receipt = m.seen()[-1]
    assert receipt.count(LEFT) == 1 and "because it changed" in receipt


def test_fix1_the_copy_edited_between_card_and_tap_writes_nothing_and_family_is_left(m):
    over(m)
    m.tells("This is a reminder that your PT visit today was cancelled", ask(REMOVE_PT))
    assert "(Gmail and Family)" in m.seen()[-1]
    m.icloud.human_edit(m.copy_path, "SUMMARY:", "SUMMARY:Edited ")
    m.tap("Approve")
    assert m.copy_path in m.icloud.events and "Edited" in m.icloud.events[m.copy_path][1]
    assert state(m) == "done"
    assert "since your card, so nothing was written" in " ".join(m.seen()[-2:])


def test_fix1_the_delete_carries_the_version_seen_at_planning(m):
    over(m)
    planned = m.icloud.events[m.copy_path][0]
    sent = []
    real = m.client.remove_at

    def remove_at(href, etag, *a, **kw):
        sent.append(etag)
        return real(href, etag, *a, **kw)
    m.client.remove_at = remove_at
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert sent == [planned] and m.copy_path not in m.icloud.events


def test_fix2_rescheduled_to_later_today_while_its_record_says_done_is_gmail_only(m):
    over(m)
    ev = m.gmail.events[PT_ID]
    ev.update(etag='"2"', start={"dateTime": at(19).isoformat(), "timeZone": TZ},
              end={"dateTime": at(20).isoformat(), "timeZone": TZ})
    # As on main: the copy stays its own event, so he names the Gmail one.
    out = m.tells("PT today was cancelled, take it off", ask(change("gmail", "remove", PT_TITLE)))
    assert "(Gmail and Family)" not in said(m, out)
    through(m, out)
    assert gmail_gone(m)
    assert m.copy_path in m.icloud.events and state(m) == "done"
    receipt = m.seen()[-1]
    assert "(Gmail)" in receipt and "Family" not in receipt


def test_fix2_a_removal_named_on_yesterday_leaves_the_copy(m):
    over(m)
    m.clock.t = at(9) + NEXT_DAY                                       # the next morning
    m.days_done()
    # Never linked for a day that isn't today, even where a read of yesterday is planned from.
    first, _, _, _ = m.cc._pool("gmail", [TODAY], ended=True)
    assert not any(g.copies for g in first if g.calendar == "gmail")
    out = m.tells("PT yesterday was cancelled, take it off",
                  ask(change("gmail", "remove", PT_TITLE, dates=TODAY.isoformat())))
    assert "(Gmail and Family)" not in said(m, out)
    assert m.copy_path in m.icloud.events and state(m) == "done" and not gmail_gone(m)


def test_fix2_a_step_run_the_next_day_leaves_the_copy(m):
    over(m)
    g = next(f for f in m.cc._pool("gmail", [TODAY], ended=True)[0] if f.calendar == "gmail")
    step = m.cc._copy_remove(g.copies[0])
    assert step.spec["ended"]["day"] == TODAY.isoformat() and step.spec["ended"]["end"]
    again = m.cc._rebuild({"spec": step.spec, "what": step.what, "rows": step.rows, "removed": []})
    m.clock.t = at(0, 30) + NEXT_DAY      # 12:30 AM there: an approved card tapped late
    from harness.calendar_change import COPY_LEFT, Stopped
    try:
        again.run()
    except Stopped as s:
        assert s.kind == COPY_LEFT and "isn't today any more" in s.words
    else:
        raise AssertionError("the copy was taken off on another day")
    assert m.copy_path in m.icloud.events and state(m) == "done"


def test_fix2_a_card_tapped_the_next_day_writes_nothing(m):
    over(m)
    m.tells("This is a reminder that your PT visit today was cancelled", ask(REMOVE_PT))
    m.clock.t = at(0, 30) + NEXT_DAY
    m.days_done()
    m.tap("Approve")
    assert m.copy_path in m.icloud.events and state(m) == "done" and not gmail_gone(m)


def undo_card(m):
    return max(cid for cid in m.link.cards if any(c["label"] == "Undo" for r in m.link.cards[cid]["rows"]
                                                    for c in r["components"]))


def tap_card(m, cid, label):
    custom = next(c["custom_id"] for r in m.link.cards[cid]["rows"] for c in r["components"] if c["label"] == label)
    from harness.handover import Handover
    return m.send(Handover(kind="press", press={"id": str(500 + len(m.link.answers)), "token": "t", "app": "999",
                                                "custom_id": custom, "message_id": str(cid)}))


def test_fix3_the_undo_entry_says_this_removal_set_the_record(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    import json
    row = m.ledger.db.execute("SELECT proposal_id, undo_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    mine = [r for st in json.loads(row["undo_json"]) for r in st.get("rows") or [] if r.get("ended")]
    assert len(mine) == 1
    now = m.row("family_copies", m.copy_key)
    e = mine[0]["ended"]
    assert e["set"] is True and e["uid"] == m.copy_uid and e["href"] == now["href"]
    assert e["wrote"] == now["rev"] and e["rev"] < e["wrote"]             # the row as planned, and as it wrote it


def test_fix3_a_later_removal_of_the_same_copy_then_the_older_undo_leaves_family(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    older = undo_card(m)
    # The copy came back and a later change removed it again: its confirmed delete moves the record as _keep_rows
    # does, from the row as that later change planned it.
    m.clock.advance(minutes=1)
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET state='done' WHERE key=?", (m.copy_key,))
        r = db.execute("SELECT * FROM family_copies WHERE key=?", (m.copy_key,)).fetchone()
        m.cc._keep_rows(db, [{"table": "family_copies", "key": m.copy_key, "set": {"state": "asked_off"},
                              "was": {"state": "done"}, "undo_from": ["asked_off"],
                              "ended": {"uid": m.copy_uid, "href": r["href"], "rev": r["rev"]}}],
                        "a-later-change")
    assert state(m) == "asked_off"
    tap_card(m, older, "Undo")
    assert not gmail_gone(m)
    assert m.copy_path not in m.icloud.events                # Family not restored for the older change
    assert state(m) == "asked_off"
    assert ENDED_COPY_NOT_BACK in m.seen()[-1]


def test_fix3_the_same_uid_at_another_href_is_not_restored(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET href=? WHERE key=?", (FAMILY_PATH + "elsewhere.ics", m.copy_key))
    m.tap("Undo")
    assert not gmail_gone(m)
    assert m.copy_path not in m.icloud.events and state(m) == "asked_off"
    words = m.seen()[-1]
    assert "Gmail only" in words and ENDED_COPY_NOT_BACK in words


def test_fix4_a_restart_between_the_skip_and_the_gmail_restore_still_says_gmail_only(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    copier(m)._let_go({})                                     # the record moves on: Family will be skipped
    assert state(m) == "cancelled"
    real = m.cc._undo_step
    calls = []

    def cut(step, latest):
        calls.append(step["cal"])
        raise RuntimeError("the power went")                 # after the skip, before the Gmail restore
    m.cc._undo_step = cut
    try:
        m.tap("Undo")
    except RuntimeError:
        pass
    assert calls == ["gmail"] and gmail_gone(m)
    m.cc._undo_step = real
    m.cc.reconcile_after_restart()
    later(m)
    assert not gmail_gone(m)
    assert m.copy_path not in m.icloud.events and state(m) == "cancelled"
    words = m.seen()[-1]
    assert "Gmail only" in words and ENDED_COPY_NOT_BACK in words and "back the way it was" not in words


def test_fix5_the_record_moved_inside_the_delete_is_said_in_the_receipt(m):
    over(m)
    real = m.cc._family_delete

    def delete(*a, **kw):                                     # past the record check, inside the delete itself
        out = real(*a, **kw)
        with m.ledger.tx() as db:
            db.execute("UPDATE family_copies SET state='live' WHERE key=?", (m.copy_key,))
        return out
    m.cc._family_delete = delete
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.cc._family_delete = real
    assert gmail_gone(m) and m.copy_path not in m.icloud.events
    assert state(m) == "live"
    receipt = m.seen()[-1]
    assert receipt.count(ROW_KEPT) == 1
    m.tap("Undo")                                             # Gmail only: this removal never set the record
    assert not gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "live"
    assert ENDED_COPY_NOT_BACK in m.seen()[-1]


def test_fix5_the_record_moved_inside_the_restore_is_said_in_the_undo(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    real = m.cc._undo_step

    def step(st, latest):
        out = real(st, latest)
        if st["cal"] == "family":
            with m.ledger.tx() as db:
                db.execute("UPDATE family_copies SET state='cancelled' WHERE key=?", (m.copy_key,))
        return out
    m.cc._undo_step = step
    m.tap("Undo")
    assert not gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "cancelled"
    assert m.seen()[-1].count(ENDED_ROW_KEPT_UNDO) == 1


def test_fix6a_a_read_finding_the_unsure_delete_did_not_land_reverts_nothing(m):
    over(m)
    real_remove = m.client.remove_at
    m.client.remove_at = lambda *a, **kw: caldav.Outcome("unknown")      # never applied, and no answer
    reverted = []
    real_undo_rows = m.cc._undo_rows

    def undo_rows(db, rows):
        reverted.extend(r for r in rows if r.get("ended"))
        return real_undo_rows(db, rows)
    m.cc._undo_rows = undo_rows
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    before = dict(m.row("family_copies", m.copy_key))
    assert before["state"] == "done" and m.copy_path in m.icloud.events
    later(m)                                          # the read finds the copy still there; its one retry is lost too
    later(m)
    m.client.remove_at = real_remove
    assert m.copy_path in m.icloud.events
    assert dict(m.row("family_copies", m.copy_key)) == before            # the record never moved
    assert reverted == []
    # As for any part that went only partway: the Gmail half is put back, and he hears it.
    assert not gmail_gone(m) and "Not done" in m.seen()[-1]


def test_fix6b_the_record_moved_by_the_copier_before_confirmation_is_said_and_undo_is_gmail_only(m):
    over(m)
    real_remove = m.client.remove_at

    def lost(*a, **kw):
        real_remove(*a, **kw)
        return caldav.Outcome("unknown")             # it went; the answer didn't
    m.client.remove_at = lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.client.remove_at = real_remove
    assert m.copy_path not in m.icloud.events and state(m) == "done"
    with m.ledger.tx() as db:                        # the copier moves the record before a read confirms the delete
        db.execute("UPDATE family_copies SET state='live' WHERE key=?", (m.copy_key,))
    moved = "live"
    later(m)
    assert state(m) == moved
    receipt = m.seen()[-1]
    assert receipt.count(ROW_KEPT) == 1
    m.tap("Undo")
    assert not gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == moved
    words = m.seen()[-1]
    assert "Gmail only" in words and ENDED_COPY_NOT_BACK in words


def test_fix7_the_copy_left_sentence_is_said_exactly_once(m):
    over(m)
    flip_during_gmail_removal(m, "live")
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    receipt = m.seen()[-1]
    assert receipt.count(LEFT) == 1
    import json
    plan = json.loads(m.ledger.db.execute("SELECT settle_json FROM calendar_changes ORDER BY rowid DESC"
                                          ).fetchone()[0] or "{}")
    assert sum(LEFT in n for n in plan.get("notes", [])) <= 1





# -- review round 2: the row itself is the proof --------------------------------------------------------------------
import json  # noqa: E402

import pytest  # noqa: E402


def undo_entry(m):
    row = m.ledger.db.execute("SELECT undo_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    return [r for st in json.loads(row["undo_json"]) for r in st.get("rows") or [] if r.get("ended")]


def plan_notes(m):
    row = m.ledger.db.execute("SELECT settle_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    return json.loads(row[0] or "{}").get("notes", [])


@pytest.mark.parametrize("col,value", [("uid", "hx-a-new-copy"), ("href", FAMILY_PATH + "elsewhere.ics"),
                                       ("title", COPY_TITLE + " (edited)")])
def test_r2_fix1_the_row_changed_while_state_stays_done_before_the_commit_stamps_nothing(m, col, value):
    over(m)
    real = m.cc._family_delete

    def delete(*a, **kw):                                     # past the pre-delete check, before the record moves
        out = real(*a, **kw)
        with m.ledger.tx() as db:
            db.execute(f"UPDATE family_copies SET {col}=? WHERE key=?", (value, m.copy_key))
        return out
    m.cc._family_delete = delete
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.cc._family_delete = real
    row = m.row("family_copies", m.copy_key)
    assert row["state"] == "done" and row[col] == value                 # nothing stamped
    assert m.seen()[-1].count(ROW_KEPT) == 1
    assert [r["ended"]["set"] for r in undo_entry(m)] == [False]
    m.tap("Undo")
    assert not gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "done"
    assert ENDED_COPY_NOT_BACK in m.seen()[-1]


def test_r2_fix1_the_move_is_one_conditional_update_of_the_planned_row(m):
    over(m)
    planned = dict(m.row("family_copies", m.copy_key))
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    row = m.row("family_copies", m.copy_key)
    (e,) = [r["ended"] for r in undo_entry(m)]
    assert e["rev"] == planned["rev"] and e["wrote"] == row["rev"] != planned["rev"]
    assert e["uid"] == planned["uid"] and e["href"] == planned["href"] and row["state"] == "asked_off"


def test_r2_fix2_hand_set_after_the_removal_then_undo_puts_back_gmail_only(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    with m.ledger.tx() as db:                                 # only the hand flag: state, uid, href all as written
        db.execute("UPDATE family_copies SET hand=1 WHERE key=?", (m.copy_key,))
    m.tap("Undo")
    assert not gmail_gone(m) and m.copy_path not in m.icloud.events
    row = m.row("family_copies", m.copy_key)
    assert row["state"] == "asked_off" and row["hand"] == 1
    words = m.seen()[-1]
    assert "Gmail only" in words and ENDED_COPY_NOT_BACK in words


def test_r2_fix2_a_later_non_ended_removal_then_the_older_undo_leaves_family(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    older = undo_card(m)
    # The copy came back live, and a later removal of the live copy (_copy_remove's rows) took it to asked_off again.
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET state='live' WHERE key=?", (m.copy_key,))
        m.cc._keep_rows(db, [{"table": "family_copies", "key": m.copy_key, "set": {"state": "asked_off"},
                              "was": {"state": "live"}}], "a-later-change")
    assert state(m) == "asked_off"
    tap_card(m, older, "Undo")
    assert not gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "asked_off"
    assert ENDED_COPY_NOT_BACK in m.seen()[-1]


def test_r2_fix2_the_restore_moves_the_record_back_only_from_the_row_it_wrote(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    real = m.cc._undo_step

    def step(st, latest):
        out = real(st, latest)
        if st["cal"] == "family":                             # a write after the check, every field as it was
            with m.ledger.tx() as db:
                db.execute("UPDATE family_copies SET updated_at=updated_at WHERE key=?", (m.copy_key,))
        return out
    m.cc._undo_step = step
    m.tap("Undo")
    assert m.copy_path in m.icloud.events and state(m) == "asked_off"
    assert m.seen()[-1].count(ENDED_ROW_KEPT_UNDO) == 1


def reschedule_before_gmail_read(m, **change):
    """The Gmail event is edited after the run planned the change, before its removal reads it again."""
    real = m.cc._plan_all

    def plan_all(*a, **kw):
        out = real(*a, **kw)
        if kw.get("run"):
            m.gmail.events[PT_ID] = {**m.gmail.events[PT_ID], **change}     # a new version, as Google keeps it
        return out
    m.cc._plan_all = plan_all


def test_r2_fix3_a_reschedule_after_planning_is_refused_by_the_card_fence_and_family_is_untouched(m):
    over(m)
    reschedule_before_gmail_read(m, etag='"7"', end={"dateTime": at(13, 30).isoformat(), "timeZone": TZ})
    m.tells("PT today was cancelled, take it off", ask(REMOVE_PT))
    assert not gmail_gone(m)                                         # nothing sent to Gmail at the old version
    assert m.copy_path in m.icloud.events and state(m) == "done"     # so Family untouched


def test_r2_fix3_a_reschedule_with_no_card_fence_still_leaves_family(m):
    over(m)
    m.cc._card_etag = lambda calendar, ident, fresh="", same=None, shared=False: fresh   # no card's compare
    reschedule_before_gmail_read(m, etag='"7"', end={"dateTime": at(13, 30).isoformat(), "timeZone": TZ})
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m)                                             # removed at the new version, not the planned one
    assert m.copy_path in m.icloud.events and state(m) == "done"     # so Family untouched
    receipt = m.seen()[-1]
    assert receipt.count(LEFT) == 1 and "removed as I planned it" in receipt
    assert "(Gmail and Family)" not in receipt


def test_r2_fix3_a_gmail_removal_sent_without_the_planned_version_leaves_family(m):
    over(m)
    m.cc._gmail_guard = lambda e: None                       # sent with no If-Match: nothing establishes the version
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"
    assert m.seen()[-1].count(LEFT) == 1


def test_r3_cut_on_the_retry_path_a_gmail_removal_confirmed_only_by_a_read_leaves_family(m):
    over(m)
    real = m.gmail.drop

    def lost(address, uid, etag):
        real(address, uid, etag)
        return caldav.Outcome("unknown")
    m.gmail.drop = lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.gmail.drop = real
    assert m.copy_path in m.icloud.events
    later(m)
    assert gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"
    receipt = m.seen()[-1]
    assert receipt.count(LEFT) == 1 and "can't be sure my removal is what took it off" in receipt
    assert "(Gmail and Family)" not in receipt


def test_r3_cut_a_refused_delete_whose_answer_is_lost_then_someone_elses_delete_leaves_family(m):
    """Round 3's finding: the If-Match delete is refused (412) and that answer is lost; the event is then
    rescheduled and deleted by someone else. A read finds it gone, and the Family copy must stay."""
    over(m)

    def refused_and_lost(address, uid, etag):
        m.gmail.log.append(("drop", uid))
        m.gmail.events[uid]["status"] = "cancelled"          # someone else's delete, after a reschedule
        return caldav.Outcome("unknown")
    real = m.gmail.drop
    m.gmail.drop = refused_and_lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.gmail.drop = real
    later(m)
    assert gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"
    assert "(Gmail and Family)" not in m.seen()[-1]


def test_r2_fix4_unsure_delete_confirmed_by_a_read_then_undo_restores_the_copy(m):
    over(m)
    real_remove = m.client.remove_at

    def lost(*a, **kw):
        real_remove(*a, **kw)
        return caldav.Outcome("unknown")
    m.client.remove_at = lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.client.remove_at = real_remove
    assert state(m) == "done"
    later(m)
    assert state(m) == "asked_off"
    (e,) = [r["ended"] for r in undo_entry(m)]
    assert e["set"] is True and e["wrote"] == m.row("family_copies", m.copy_key)["rev"]
    m.tap("Undo")
    assert not gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"
    assert m.seen()[-1].startswith("Undone.")


def test_r2_fix5_ended_sentences_said_once_after_a_restart_retry(m):
    over(m)
    real = m.gmail.drop

    def lost(address, uid, etag):
        real(address, uid, etag)
        return caldav.Outcome("unknown")
    m.gmail.drop = lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.gmail.drop = real
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET state='live' WHERE key=?", (m.copy_key,))
    m.cc.reconcile_after_restart()
    later(m)
    later(m)
    receipt = m.seen()[-1]
    assert receipt.startswith("Done") and receipt.count(LEFT) == 1
    assert sum(LEFT in x for x in " ".join(m.seen()).split("\n")) == 1
    assert sum(LEFT in n for n in plan_notes(m)) == 1


# -- v3: the six points of this change, each with its own tests ------------------------------------------------------
# Point 2 (matched by its own UID and the planned version, never by title or time) is held by the fix1 tests above
# (another event at the same href, the copy edited, the delete's If-Match) and the hand-made event test.
from harness.calendar_change import Found  # noqa: E402


def plan_of(m):
    row = m.ledger.db.execute("SELECT settle_json FROM calendar_changes ORDER BY rowid DESC").fetchone()
    return json.loads(row[0] or "{}")


def gmail_rec(m):
    return next(r for part in plan_of(m)["parts"] for r in part["steps"]
                if (r.get("spec") or {}).get("fn") == "gmail_remove")


def left_named(receipt):
    return f"{LEFT}, {COPY_TITLE}, on Family" in receipt and "never came back" in receipt


def test_p1_the_copy_goes_on_gmails_own_success_answer(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    rec = gmail_rec(m)
    assert rec["entry"]["answered"] is True and not rec.get("by_read")
    assert gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "asked_off"


def test_p1_an_answered_delete_confirmed_later_by_a_read_still_counts(m):
    """Gmail answered success, but its own read lagged: the answer is the proof, so the copy goes after the read."""
    over(m)
    real = m.gmail.really_gone
    lag = [True]

    def really_gone(address, uid):
        if lag:
            lag.pop()
            return False
        return real(address, uid)
    m.gmail.really_gone = really_gone
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    assert m.copy_path in m.icloud.events                    # waits for the read that settles Gmail
    later(m)
    assert gmail_rec(m)["entry"]["answered"] is True
    assert gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "asked_off"


def test_p1_the_lost_412_sequence_leaves_the_copy_and_names_it(m):
    """Round 3's finding of pull request 170, as it happens: the event is moved after planning, so the If-Match delete
    is refused with 412; that answer is lost; someone then removes the moved event. A read finds it gone, which
    doesn't prove this delete did it: the Family copy stays, and the receipt says so, naming the copy."""
    over(m)
    real = m.gmail.drop
    answers = []

    def stale_then_lost(address, uid, etag):
        ev = m.gmail.events[uid]
        ev.update(start={"dateTime": at(18).isoformat(), "timeZone": TZ},
                  end={"dateTime": at(19).isoformat(), "timeZone": TZ})
        m.gmail._bump(uid)                                    # moved: a new version
        out = real(address, uid, etag)
        answers.append(out.status)
        m.gmail.events[uid]["status"] = "cancelled"            # removed separately, by someone else
        m.gmail._bump(uid)
        return caldav.Outcome("unknown")                       # the 412 never reached us
    m.gmail.drop = stale_then_lost
    family_before = dict(m.icloud.events)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.gmail.drop = real
    assert answers == [412]
    later(m)
    assert gmail_gone(m)
    rec = gmail_rec(m)
    assert rec["status"] == "landed" and rec.get("by_read") and not rec["entry"].get("answered")
    assert m.icloud.events == family_before and state(m) == "done"
    receipt = m.seen()[-1]
    assert left_named(receipt) and receipt.count(LEFT) == 1 and "(Gmail and Family)" not in receipt
    m.tap("Undo")                                              # nothing of Family's to put back
    assert m.icloud.events == family_before and state(m) == "done"


def test_p1_a_412_that_arrives_leaves_both_as_they_are(m):
    over(m)
    real = m.gmail.drop

    def stale(address, uid, etag):
        m.gmail._bump(uid)                                    # changed since planning: the If-Match is refused
        return real(address, uid, etag)
    m.gmail.drop = stale
    family_before = dict(m.icloud.events)
    m.tells("PT today was cancelled, take it off", ask(REMOVE_PT))
    m.gmail.drop = real
    assert not gmail_gone(m)
    assert m.icloud.events == family_before and state(m) == "done"
    assert m.seen()[-2].startswith("Not applied.")              # and a fresh card follows, for his tap


def test_p1_gone_on_read_is_never_proof_after_a_restart_either(m):
    over(m)
    real = m.gmail.drop

    def lost(address, uid, etag):
        real(address, uid, etag)
        return caldav.Outcome("unknown")
    m.gmail.drop = lost
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    m.gmail.drop = real
    m.cc.reconcile_after_restart()
    later(m)
    later(m)
    assert gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"
    assert left_named(m.seen()[-1])


def test_p3_a_later_removal_with_the_clock_at_the_older_stamp_never_reads_as_the_older_one(m):
    """170's follow-up: the clock gives the later write the very stamp the older removal wrote. Every field the older
    Undo used to compare is then as it wrote it, but the revision isn't, so the older Undo leaves Family."""
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    older = undo_card(m)
    wrote = dict(m.row("family_copies", m.copy_key))
    m.clock.t = datetime.fromisoformat(wrote["updated_at"])  # pinned to the older removal's own stamp
    with m.ledger.tx() as db:
        db.execute("UPDATE family_copies SET state='live', updated_at=? WHERE key=?", (wrote["updated_at"], m.copy_key))
        m.cc._keep_rows(db, [{"table": "family_copies", "key": m.copy_key, "set": {"state": "asked_off"},
                              "was": {"state": "live"}}], "a-later-change")
    now = dict(m.row("family_copies", m.copy_key))
    assert {k: v for k, v in now.items() if k != "rev"} == {k: v for k, v in wrote.items() if k != "rev"}
    assert now["rev"] > wrote["rev"]
    tap_card(m, older, "Undo")
    assert not gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "asked_off"
    assert ENDED_COPY_NOT_BACK in m.seen()[-1]


def test_p3_every_write_of_a_record_takes_a_new_revision_never_handed_out_twice(m):
    db = m.ledger.db
    seen = [m.row("family_copies", m.copy_key)["rev"]]
    for sql in ("UPDATE family_copies SET state=state WHERE key=?",           # a write that changes nothing
                "UPDATE family_copies SET state='done' WHERE key=?",
                "UPDATE family_copies SET rev=rev WHERE key=?"):
        with m.ledger.tx() as tx:
            tx.execute(sql, (m.copy_key,))
        seen.append(m.row("family_copies", m.copy_key)["rev"])
    cols = [c[1] for c in db.execute("PRAGMA table_info(family_copies)") if c[1] != "rev"]
    with m.ledger.tx() as tx:
        tx.execute(f"INSERT INTO family_copies({','.join(cols)}) SELECT {','.join('k2' if c == 'key' else c for c in cols)}"
                   " FROM (SELECT *, 'another' AS k2 FROM family_copies WHERE key=?)", (m.copy_key,))
    seen.append(m.row("family_copies", "another")["rev"])
    assert seen == sorted(seen) and len(set(seen)) == len(seen)
    assert db.execute("SELECT n FROM row_revs WHERE name='family_copies'").fetchone()[0] == seen[-1]


def test_p3_the_revision_survives_reopening_the_ledger(m):
    from harness.ledger import Ledger
    before = m.row("family_copies", m.copy_key)["rev"]
    again = Ledger(m.ledger.path, clock=m.clock)
    with again.tx() as db:
        db.execute("UPDATE family_copies SET state='done' WHERE key=?", (m.copy_key,))
    assert again.db.execute("SELECT rev FROM family_copies WHERE key=?", (m.copy_key,)).fetchone()[0] > before


def test_p4_a_note_is_kept_once_per_identity_never_by_its_text(m):
    from harness.calendar_change import CalendarChange
    plan = {"notes": []}
    CalendarChange._note(plan, "left:a", "same words")
    CalendarChange._note(plan, "left:a", "same words")
    CalendarChange._note(plan, "left:b", "same words")        # another copy with the same title: its own line
    assert plan["notes"] == ["same words", "same words"] and plan["noted"] == ["left:a", "left:b"]


def test_p4_two_same_titled_copies_whose_records_moved_each_get_their_line(m):
    plan = {"notes": []}
    rows = [{"key": k, "ended": {"title": COPY_TITLE}} for k in ("one", "two")]
    m.cc._note_kept(plan, rows)
    m.cc._note_kept(plan, rows)                               # said again after a restart: still once each
    assert plan["notes"] == [ROW_KEPT, ROW_KEPT]


def test_p4_the_receipt_says_what_the_plan_noted_as_it_is(m):
    over(m)
    flip_during_gmail_removal(m, "live")
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    plan = plan_of(m)
    assert plan["noted"] == [f"left:{m.copy_key}"]
    assert m.seen()[-1].count(LEFT) == 1


def track_undo(m):
    calls = []
    real = m.cc._undo_step

    def step(st, latest):
        calls.append(st["cal"])
        return real(st, latest)
    m.cc._undo_step = step
    return calls


def test_p5_undo_puts_the_gmail_event_back_before_the_copy(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    calls = track_undo(m)
    m.tap("Undo")
    assert calls == ["gmail", "family"]
    assert not gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"


def test_p5_a_gmail_restore_that_is_cut_off_leaves_the_copy_off_until_gmail_is_back(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    real = m.cc._undo_step
    calls = []

    def cut(st, latest):
        calls.append(st["cal"])
        raise RuntimeError("the power went")                 # before Gmail's event is back
    m.cc._undo_step = cut
    try:
        m.tap("Undo")
    except RuntimeError:
        pass
    assert calls == ["gmail"]
    assert gmail_gone(m) and m.copy_path not in m.icloud.events and state(m) == "asked_off"
    m.cc._undo_step = real
    calls = track_undo(m)
    m.cc.reconcile_after_restart()
    later(m)
    assert calls == ["gmail", "family"]
    assert not gmail_gone(m) and m.copy_path in m.icloud.events and state(m) == "done"


def test_p5_a_gmail_restore_the_calendar_refuses_leaves_the_copy_off(m):
    over(m)
    through(m, m.tells("PT today was cancelled, take it off", ask(REMOVE_PT)))
    calls = []

    def refused(st, latest):
        calls.append(st["cal"])
        return "failed"
    m.cc._undo_step = refused
    m.tap("Undo")
    assert calls == ["gmail"]
    assert m.copy_path not in m.icloud.events and state(m) == "asked_off"


def test_p5_the_copy_waits_while_its_gmail_event_is_among_the_steps_left(m):
    ended = {"cal": "family", "rows": [{"key": "k", "ended": {"gmail": "g1"}}]}
    gmail = {"cal": "gmail", "id": "g1"}
    other = {"cal": "gmail", "id": "g2"}
    assert m.cc._gmail_not_back(ended, [gmail, ended])
    assert not m.cc._gmail_not_back(ended, [other, ended])
    assert not m.cc._gmail_not_back(ended, [ended])
    assert m.cc._undo_order([(ended, 1), (other, 1), (gmail, 1)]) == [(other, 1), (gmail, 1), (ended, 1)]


def gmail_found(end, end_side, start_side=None):
    raw = {"id": "g", "start": start_side or {}, "end": end_side}
    return Found("g", "g", "PT", TODAY, TODAY, False, None, raw, calendar="gmail", end=end)


def test_p6_a_timed_event_is_over_once_its_end_has_passed(m):
    m.clock.t = EVENING
    done = gmail_found(at(13), {"dateTime": at(13).isoformat(), "timeZone": TZ})
    ahead = gmail_found(at(19), {"dateTime": at(19).isoformat(), "timeZone": TZ})
    assert m.cc._over_today(done) and not m.cc._over_today(ahead)


def test_p6_an_end_with_no_offset_is_read_in_the_events_own_zone(m):
    m.clock.t = EVENING                                       # 5:44 PM in his zone, 2:44 PM on the west coast
    naive = at(17).replace(tzinfo=None)
    west = gmail_found(naive, {"dateTime": naive.isoformat(), "timeZone": "America/Los_Angeles"})
    his = gmail_found(naive, {"dateTime": naive.isoformat(), "timeZone": TZ})
    assert not m.cc._over_today(west) and m.cc._over_today(his)


def test_p6_an_all_day_event_ends_at_midnight_in_its_own_zone(m):
    m.clock.t = EVENING
    tomorrow = TODAY + NEXT_DAY                               # Google's end date: the day after its last
    here = gmail_found(tomorrow, {"date": tomorrow.isoformat()})
    far_east = gmail_found(tomorrow, {"date": tomorrow.isoformat(), "timeZone": "Pacific/Kiritimati"})
    yesterday = gmail_found(TODAY, {"date": TODAY.isoformat()})
    assert not m.cc._over_today(here)                         # its day isn't over in its zone
    assert m.cc._over_today(far_east)                         # its midnight came this morning, his time
    assert not m.cc._over_today(yesterday)                    # ended before today began
    assert m.cc._ended_at(far_east) == datetime(tomorrow.year, tomorrow.month, tomorrow.day,
                                                tzinfo=ZoneInfo("Pacific/Kiritimati"))


def test_p6_the_step_rechecks_the_same_end_just_before_it_runs(m):
    over(m)
    g = next(f for f in m.cc._pool("gmail", [TODAY], ended=True)[0] if f.calendar == "gmail")
    e = g.copies[0].ended
    assert e["day"] == TODAY.isoformat() and datetime.fromisoformat(e["end"]) == at(13)
    assert e["gmail_id"] == PT_ID and isinstance(e["rev"], int)

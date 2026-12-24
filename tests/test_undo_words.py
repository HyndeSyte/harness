"""0.29.6: "undo that" reaches a change he made by tapping a card, and never one he can't have meant.

All names are invented."""
import re
from datetime import date, timedelta

import pytest

from harness import choices
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_mail_card_known_events import card_out, found, m  # noqa: F401
from test_plain_commands import MOVE_PT, PT_ID, ask, at, change, plain_prompt  # noqa: F401

pytestmark = pytest.mark.cain_builds                 # as shipped: Cain builds the change, and it just happens
DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())
BACK, MOVED = ("12:00", "13:00"), ("11:30", "12:30")


def later(m, **gone):
    m.clock.t += timedelta(**gone)
    m.days_done()


def undo(m, ref="last", mid=None, **extra):
    mid = mid or m.he_says("undo that", **extra)
    out = m.send(Handover(paired=OWNER, undo=ref, message=mid))
    for _ in range(3):
        m.c.tick()
    return out


def by_card(m, title):
    """A date from his mail, put on Family by his Apply."""
    assert m.c._mail_to_family(title, date(2026, 11, 13), None)
    m.c.tick()
    m.c.tick()


def on_family(m, title):
    return any(title in ics for _, ics in m.icloud.events.values())


def dentists(m):
    return [e for e in m.gmail.events.values() if e.get("summary") == "Dentist" and e.get("status") != "cancelled"]


def numbers(out):
    return re.findall(r"--undo (\d+)", out["said"])


def reply_to(mid):
    return {"message_reference": {"message_id": mid}}


@pytest.mark.parametrize("by_id", [False, True])
def test_a_change_in_words_is_undone_on_both_calendars_and_named(m, by_id):
    m.claude.script = [ask(MOVE_PT)]
    mid = m.he_says("PT moved to 11:30 today")
    assert m.handover(paired=OWNER, message=mid)["status"] == "executed"
    out = undo(m, mid if by_id else "last")
    assert out["status"] == "undone" and "Moved PT" in out["said"] and "7:30 AM Wed Nov 11" in out["said"], out
    assert m.gmail_times(PT_ID) == BACK and "T170000Z" in m.icloud.events[m.copy_path][1]


def test_the_undo_messages_own_id_means_the_last_change(m):
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    mid = m.he_says("undo that")
    assert undo(m, mid, mid)["status"] == "undone" and m.gmail_times(PT_ID) == BACK
    assert "Nothing more was undone" in undo(m, "last", mid)["said"]          # one message, one undo


@pytest.mark.parametrize("ref", ["reply", "last"])
def test_a_change_made_by_a_card_is_undone(m, ref):
    said = m.he_says("It is for me")                                          # his words before the tap
    by_card(m, "Patel visit")
    later(m, seconds=60)
    out = undo(m, said if ref == "reply" else "last")
    assert out["status"] == "undone" and "Patel visit" in out["said"] and not on_family(m, "Patel visit"), out


def test_two_changes_by_cards_are_asked_about_and_the_answer_undoes_one(m):
    said = m.he_says("both are for me")
    by_card(m, "Patel visit")
    by_card(m, "Lane visit")
    later(m, seconds=60)
    mid = m.he_says("undo that")
    out = undo(m, said, mid)
    assert out["status"] == "nothing" and len(numbers(out)) == 2, out
    assert on_family(m, "Patel visit") and on_family(m, "Lane visit")
    assert "Lane visit" in out["said"].split(numbers(out)[0])[0]              # the newest first
    assert undo(m, numbers(out)[1], mid)["status"] == "undone"                # "nothing" was not kept for his message
    assert not on_family(m, "Patel visit") and on_family(m, "Lane visit")


def test_a_message_with_no_change_and_no_card_after_it_undoes_nothing(m):
    by_card(m, "Patel visit")
    later(m, hours=1)
    out = undo(m, m.he_says("what time is lunch"))
    assert out["status"] == "nothing" and "Patel visit" in out["said"] and on_family(m, "Patel visit"), out
    assert undo(m, numbers(out)[0])["status"] == "undone" and not on_family(m, "Patel visit")


def test_a_change_over_a_week_old_is_asked_about(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    later(m, days=20)
    mid = m.he_says("undo that")
    out = undo(m, "last", mid)
    assert out["status"] == "nothing" and "over a week old" in out["said"] and "Wed Nov 11" in out["said"], out
    assert len(dentists(m)) == 1
    assert undo(m, numbers(out)[0], mid)["status"] == "undone" and not dentists(m)


def test_a_last_request_that_changed_nothing_never_undoes_an_older_one(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    later(m, days=2)
    assert m.tells("PT at noon today", ask(MOVE_PT))["status"] == "not a change"
    out = undo(m)
    assert out["status"] == "nothing" and "changed nothing" in out["said"] and len(dentists(m)) == 1, out


def test_a_date_from_his_mail_since_is_said_and_nothing_older_is_undone(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    later(m, hours=1)
    found(m, "Book fair")
    with m.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET state='fam_live', batch='b1', told_batch='b1'")
        choices.mint(m.ledger, kind="mail_dates_undo", target="b1", chat_id=int(OWNER), ttl_s=600, db=db)
    later(m, minutes=1)
    out = undo(m)
    assert out["status"] == "nothing" and "Book fair" in out["said"] and "Undo button" in out["said"], out
    assert len(dentists(m)) == 1


def test_an_apply_still_on_its_way_never_undoes_an_older_change(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    found(m, "Book fair")
    m.gmail.events_between = lambda *a, **k: None                             # his calendar can't be read: it waits
    with m.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET state='to_family'")
    out = undo(m)
    assert out["status"] == "nothing" and "still being done" in out["said"] and len(dentists(m)) == 1, out


def test_a_change_made_after_he_asked_is_never_undone_by_a_retry(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    later(m, minutes=1)
    mid = m.he_says("undo that")
    m.claude.script = [ask(MOVE_PT)]
    assert m.handover(paired=OWNER, message=mid)["status"] == "executed"      # built from the undo message itself
    for ref in ("last", mid):
        assert undo(m, ref, mid)["status"] == "nothing"
    assert m.gmail_times(PT_ID) == MOVED and len(dentists(m)) == 1


def test_what_he_replies_to_says_which_change(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    receipt = m.ledger.db.execute("SELECT x.message_id FROM outbox x JOIN calendar_changes c ON c.job_id=x.job_id"
                                  " WHERE x.message_id IS NOT NULL ORDER BY x.id DESC").fetchone()[0]
    later(m, minutes=1)
    cains = m.he_says("the dentist is on")
    m.d.hist[0]["author"] = {"id": "555"}                                     # Cain's own words, no card
    later(m, minutes=1)
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    later(m, minutes=1)
    out = undo(m, **reply_to(cains))                                          # the newest change came after them
    assert out["status"] == "nothing" and len(numbers(out)) == 2 and len(dentists(m)) == 1, out
    m.link.shown_as["1570052956487680999"] = receipt
    assert undo(m, **reply_to("1570052956487680999"))["status"] == "undone"
    assert not dentists(m) and m.gmail_times(PT_ID) == MOVED


def test_a_reply_to_the_mail_card_undoes_what_its_apply_did(m):
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    found(m, "Patel visit")
    shown = m.he_says("card")
    m.link.shown_as[shown] = card_out(m)
    later(m, minutes=1)
    m.tap("Apply")
    m.c.tick()
    m.c.tick()
    assert on_family(m, "Patel visit")
    later(m, minutes=1)
    assert undo(m, **reply_to(shown))["status"] == "undone"
    assert not on_family(m, "Patel visit") and m.gmail_times(PT_ID) == MOVED


def test_a_second_message_while_an_undo_runs_never_reaches_an_older_change(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    assert m.cc.undo_by_words("last")[0] == "undoing"
    m.cc.run_pending = lambda **k: None                                       # its writes haven't gone yet
    mid = m.he_says("undo that!")
    assert undo(m, "last", mid)["said"] == "That undo is already under way."
    del m.cc.run_pending
    for _ in range(3):
        m.c.tick()
    undo(m, "last", mid)
    assert m.gmail_times(PT_ID) == BACK and len(dentists(m)) == 1
    assert undo(m)["status"] == "undone" and not dentists(m)                  # asked again in a new message


def test_an_undo_kept_while_stopped_is_not_the_messages_answer(m):
    by_card(m, "Patel visit")
    m.c.commands._stop("")
    mid = m.he_says("undo that")
    assert undo(m, "last", mid)["status"] == "stopped" and m.ledger.get_meta(f"undo_for:{mid}") is None

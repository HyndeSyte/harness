"""0.29.6: "undo that" reaches a change he made by tapping a card, and never one he can't have meant.

All names are invented."""
import re
from datetime import date, timedelta

import pytest

from harness import choices
from harness.handover import Handover
from harness.ledger import iso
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


# -- one rule, every kind of change ------------------------------------------------------------------------------
def by_words(m, n):
    title = f"Errand {n}"
    m.tells(f"add {title}", ask(change("gmail", "add", title, dates="", start=at(16 + n).isoformat(),
                                       end=at(17 + n).isoformat())))


def mail_date(m, n, state="live"):
    found(m, f"Fair {n}", key=str(n) * 32)
    with m.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET state=?, batch=?, told_batch=? WHERE key=?", (state, f"b{n}", f"b{n}", str(n) * 32))
        choices.mint(m.ledger, kind="mail_dates_undo", target=f"b{n}", chat_id=int(OWNER), ttl_s=600, db=db)


def sync_write(m, n, uid="hers"):
    with m.ledger.tx() as db:
        db.execute("INSERT INTO sync_journal(key, cal, op, ext_id, state, at, fence) VALUES(?,'family','create',?,"
                   "'readback',?,1)", (f"copy|gmail|{uid}{n}@google.com||", f"x{n}", iso(m.ledger.now())))


def invitation(m, n):
    m.ledger.event("imip_done", {"method": "REQUEST"})


KINDS = {"words": by_words, "card": lambda m, n: by_card(m, f"Visit {n}"), "mail": mail_date,
         "school": lambda m, n: mail_date(m, n, "fam_live"), "sync": sync_write, "invitation": invitation}
REACHED = ("words", "card")


def undone(m):
    return m.ledger.db.execute("SELECT COUNT(*) FROM calendar_changes WHERE undo_state='undone'").fetchone()[0]


@pytest.mark.parametrize("second", [None, *KINDS])
@pytest.mark.parametrize("first", KINDS)
def test_after_the_message_named_one_change_is_undone_and_two_always_ask(m, first, second):
    named = m.he_says("ok")
    KINDS[first](m, 1)
    later(m, minutes=2)
    if second:
        KINDS[second](m, 2)
        later(m, minutes=2)
    mid = m.he_says("undo that")
    out = undo(m, named, mid)
    alone = second is None and first in REACHED
    assert (out["status"], undone(m)) == (("undone", 1) if alone else ("nothing", 0)), out
    if second:                                       # "last" is the newest of every kind, or nothing
        out = undo(m, "last", mid)
        assert (out["status"], undone(m)) == (("undone", 1) if second in REACHED else ("nothing", 0)), out


def test_the_syncs_own_write_for_a_change_is_part_of_it(m):
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    later(m, minutes=1)
    sync_write(m, "", PT_ID)
    assert undo(m)["status"] == "undone" and m.gmail_times(PT_ID) == BACK


def test_a_mail_card_never_applied_stands_for_no_change(m):
    found(m, "Lane visit")
    shown = m.he_says("card")
    m.link.shown_as[shown] = card_out(m)
    later(m, minutes=1)
    by_card(m, "Patel visit")
    later(m, minutes=1)
    out = undo(m, **reply_to(shown))
    assert out["status"] == "nothing" and "nothing went on" in out["said"] and on_family(m, "Patel visit"), out


def test_a_receipt_is_its_own_change_or_nothing(m):
    """One message, two changes, each with its receipt: the older receipt is the older change, and once it is undone
    it is never the other."""
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    first = m.ledger.db.execute("SELECT job_id FROM calendar_changes").fetchone()[0]
    receipt = m.ledger.db.execute("SELECT message_id FROM outbox WHERE job_id=? AND message_id IS NOT NULL",
                                  (first,)).fetchone()[0]
    by_card(m, "Patel visit")
    with m.ledger.tx() as db:                        # the second is another part of that message
        other = db.execute("SELECT job_id FROM calendar_changes WHERE job_id<>?", (first,)).fetchone()[0]
        m.ledger.set_meta(f"job_parent:{other}", first, db)
    shown = m.he_says("receipt")
    m.link.shown_as[shown] = receipt
    later(m, minutes=1)
    assert undo(m, **reply_to(shown))["status"] == "undone" and not dentists(m) and on_family(m, "Patel visit")
    assert undo(m, **reply_to(shown))["status"] == "nothing" and on_family(m, "Patel visit")


def test_a_number_is_that_change_or_nothing(m):
    said = m.he_says("ok")
    by_card(m, "Patel visit")                        # no message behind it
    later(m, minutes=1)
    out = undo(m, "1234567")                         # no such change: nothing else is tried
    assert out["status"] == "nothing" and "no change has that number" in out["said"] and on_family(m, "Patel visit")
    [n] = numbers(out)
    by_words(m, 1)
    later(m, minutes=1)
    assert undo(m, n)["status"] == "undone" and not on_family(m, "Patel visit") and undone(m) == 1
    for _ in range(2):                               # stale: already undone, and never the newer one
        assert undo(m, n)["status"] == "nothing" and undone(m) == 1
    assert undo(m, said)["status"] == "undone"       # one is left after that message


def test_what_he_changed_by_hand_since_is_left_and_said(m):
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    later(m, minutes=1)
    m.gmail.events[PT_ID].update(etag='"by-hand"', start={"dateTime": at(18).isoformat()},
                                 end={"dateTime": at(19).isoformat()})
    out = undo(m)
    assert out["status"] != "undone" and m.gmail_times(PT_ID) == ("18:00", "19:00"), out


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

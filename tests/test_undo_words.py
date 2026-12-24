"""0.29.10: "undo that" reaches a change he made by tapping a card, and never one he can't have meant.

All names are invented."""
import json
import re
from datetime import date, timedelta

import pytest

from harness import caldav, choices
from harness.handover import Handover
from harness.ledger import iso
from harness.undo_target import Asked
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


def invitation(m, n):
    m.ledger.event("imip_done", {"method": "REQUEST"})


KINDS = {"words": by_words, "card": lambda m, n: by_card(m, f"Visit {n}"), "mail": mail_date,
         "school": lambda m, n: mail_date(m, n, "fam_live"), "invitation": invitation}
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
    by_words(m, 2)
    later(m, minutes=1)
    assert len(numbers(undo(m, said))) == 2         # two are left after that message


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
    assert undo(m)["status"] == "nothing" and len(dentists(m)) == 1           # nor does a new message after it


def two_changes(m):
    first = m.he_says("add the dentist 3 to 4 today")
    m.claude.script = [ask(DENTIST)]
    m.handover(paired=OWNER, message=first)
    later(m, minutes=1)
    by_words(m, 1)
    later(m, minutes=1)
    return first


@pytest.mark.parametrize("ref", ["last", "its own id", "an older message"])
def test_a_bare_undo_right_after_an_undo_asks_and_writes_nothing(m, ref):
    older = m.he_says("ok")
    two_changes(m)
    assert undo(m)["status"] == "undone"
    later(m, minutes=1)
    before = {k: dict(e) for k, e in m.gmail.events.items()}
    mid = m.he_says("undo that")
    out = undo(m, {"last": "last", "its own id": mid}.get(ref, older), mid)
    assert out["status"] == "nothing" and "last thing done was an undo" in out["said"] and "Dentist" in out["said"], out
    assert m.gmail.events == before and undone(m) == 1
    assert undo(m, numbers(out)[0])["status"] == "undone" and not dentists(m)          # his answer


@pytest.mark.parametrize("by", ["number", "message", "receipt"])
def test_a_second_undo_that_names_its_change_runs(m, by):
    first = two_changes(m)
    assert undo(m)["status"] == "undone"
    later(m, minutes=1)
    mid, ref, extra = None, first, {}
    if by == "number":                               # "last" says the numbers, and the same message goes again with one
        mid = m.he_says("undo the dentist one too")
        ref = numbers(undo(m, "last", mid))[0]
    elif by == "receipt":
        ref, extra = "last", reply_to("1570052956487680999")
        m.link.shown_as["1570052956487680999"] = m.ledger.db.execute(
            "SELECT x.message_id FROM outbox x JOIN calendar_changes c ON c.job_id=x.job_id WHERE x.message_id IS NOT"
            " NULL ORDER BY c.created_at, x.id").fetchone()[0]
    assert undo(m, ref, mid, **extra)["status"] == "undone" and not dentists(m)


def test_the_same_message_handed_over_twice_gets_no_question(m):
    two_changes(m)
    mid = m.he_says("undo that")
    assert undo(m, "last", mid)["status"] == "undone"
    out = undo(m, "last", mid)
    assert out["status"] == "undone" and "Nothing more was undone" in out["said"] and not numbers(out), out
    assert undone(m) == 1 and len(dentists(m)) == 1


def test_a_new_change_after_an_undo_is_the_one_taken_back(m):
    two_changes(m)
    assert undo(m)["status"] == "undone"
    later(m, minutes=1)
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    later(m, minutes=1)
    assert undo(m)["status"] == "undone" and m.gmail_times(PT_ID) == BACK and len(dentists(m)) == 1


def test_right_after_the_undo_button_on_a_mail_message_too(m):
    two_changes(m)
    mail_date(m, 1)
    with m.ledger.tx() as db:                        # he tapped its Undo, and the date is off
        db.execute("UPDATE choices SET consumed_at=? WHERE kind='mail_dates_undo'", (iso(m.ledger.now()),))
        db.execute("UPDATE mail_dates SET state='gone'")
    later(m, minutes=1)
    out = undo(m)
    assert out["status"] == "nothing" and len(numbers(out)) == 2 and undone(m) == 0, out


def test_a_later_read_of_the_undone_change_is_not_a_later_undo(m):
    """A change not confirmed yet is read for again after its undo, and each read saves its row."""
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    plan = json.loads(m.ledger.db.execute("SELECT settle_json FROM calendar_changes").fetchone()[0])
    plan.update(unverified=[0], recheck=[iso(m.clock() + timedelta(minutes=n)) for n in (4, 20)])
    with m.ledger.tx() as db:
        db.execute("UPDATE calendar_changes SET state='unverified', settle_json=?", (json.dumps(plan),))
    later(m, minutes=1)
    assert undo(m)["status"] == "undone"
    later(m, minutes=1)
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    made = m.ledger.db.execute("SELECT MAX(created_at) FROM calendar_changes").fetchone()[0]
    later(m, minutes=3)
    m.c.tick()
    assert m.ledger.db.execute("SELECT updated_at FROM calendar_changes WHERE undo_state='undone'").fetchone()[0] > made
    assert undo(m)["status"] == "undone" and m.gmail_times(PT_ID) == BACK


def test_an_older_undo_still_being_read_for_does_not_hide_a_newer_change(m):
    m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    later(m, minutes=1)
    assert m.cc.undo_by_words("last")[0] == "undoing"
    for change_too in (True, False):                 # Gmail doesn't answer: the undo is read for again, and again
        m.gmail.down = True
        m.c.tick()
        m.gmail.down = False
        assert m.ledger.db.execute("SELECT 1 FROM calendar_changes WHERE undo_state='settling'").fetchone()
        if change_too:
            m.clock.t += timedelta(seconds=10)
            m.tells("PT moved to 11:30 today", ask(MOVE_PT))
            later(m, minutes=2)
    assert undo(m)["status"] == "undone" and m.gmail_times(PT_ID) == BACK


def test_an_undo_still_running_is_the_newest_thing_though_its_change_is_older(m):
    first = two_changes(m)
    later(m, minutes=1)
    assert m.cc.undo_by_words(first)[0] == "undoing"
    assert m.cc.undo_by_words("last") == ("undoing", "That undo is already under way.", None)


def test_an_undo_kept_while_stopped_is_not_the_messages_answer(m):
    by_card(m, "Patel visit")
    m.c.commands._stop("")
    mid = m.he_says("undo that")
    assert undo(m, "last", mid)["status"] == "stopped" and m.ledger.get_meta(f"undo_for:{mid}") is None


# -- with the corrections (0.29.6) and the days (0.29.7) under it ------------------------------------------

LANE = change("gmail", "add", "Lane visit", dates="", start=at(17).isoformat(), end=at(18).isoformat())


def built(m, mid, *changes):
    return m.handover(paired=OWNER, message=mid, change={"changes": [dict(c, every="", kind="") for c in changes]})


def test_undo_waits_for_a_correction_of_an_older_message_and_keeps_no_answer(m):
    first = m.he_says("PT moved to 11:30 today")
    built(m, first, MOVE_PT)
    later(m, minutes=1)
    built(m, m.he_says("add the dentist 3 to 4 today"), DENTIST)
    later(m, minutes=1)
    job = m.ledger.db.execute("SELECT id FROM jobs WHERE message_id=?", (int(first),)).fetchone()[0]
    fix = change("gmail", "move", "PT", start=at(10).isoformat(), end=at(11).isoformat())
    assert m.c._change_again(job, {"changes": [dict(fix, every="", kind="")]}) is None
    ends, mid = [], m.he_says("undo that")
    m.c._undo_handover(type("H", (), {"undo": "last", "finish": lambda self, *a, **k: ends.append(a)})(), Asked(id=mid))
    assert ends[0][0] == "busy" and len(dentists(m)) == 1, ends
    for _ in range(3):
        m.c.tick()
    assert undo(m, "last", mid)["status"] == "undone"                         # not kept: the same message, again
    assert m.gmail_times(PT_ID) == MOVED and len(dentists(m)) == 1


def test_a_correction_that_changed_nothing_never_undoes_another_messages_change(m):
    first = m.he_says("PT moved to 11:30 today")
    built(m, first, MOVE_PT)
    later(m, minutes=1)
    built(m, m.he_says("add the dentist 3 to 4 today"), DENTIST)
    later(m, minutes=1)
    out = built(m, first, change("gmail", "move", "Swim class", start=at(10).isoformat(), end=at(11).isoformat()))
    assert out["status"] != "executed", out
    later(m, minutes=1)
    out = undo(m)
    assert out["status"] == "nothing" and "correction changed nothing" in out["said"] and len(dentists(m)) == 1, out


def test_a_second_undo_after_a_partly_worked_one_names_only_what_it_puts_back(m):
    built(m, m.he_says("Pine Lodge Nov 20 to 22 and Dec 8 to 10"), *[
        change("gmail", "add", "Pine Lodge", "", a, b) for a, b in (
            ("2026-11-20", "2026-11-22"), ("2026-12-08", "2026-12-10"))])
    dec = next(e["id"] for e in m.gmail.events.values() if e["start"].get("date") == "2026-12-08")
    real = m.gmail.drop
    m.gmail.drop = lambda a, uid, etag: caldav.Outcome("denied") if uid == dec else real(a, uid, etag)
    mid = m.he_says("undo that")
    out = undo(m, "last", mid)
    assert "Not fully undone. Back the way it was: Fri Nov 20" in out["said"] and "Not put back: Tue Dec 8" in out["said"]
    again = undo(m, "last", mid)["said"]                                      # the same message once more
    assert "Not put back: Tue Dec 8" in again and "Nothing more was undone" in again, again
    later(m, minutes=1)
    out = undo(m)["said"]                                                      # refused again: only Dec, and not back
    assert "Not put back" in out or "Not undone" in out or "Not fully undone" in out, out
    assert "Nov 20" not in out and "Taken off" not in out, out
    m.gmail.drop = real
    later(m, minutes=1)
    out = undo(m)
    assert out["status"] == "undone" and "Taken off: Pine Lodge, Tue Dec 8" in out["said"] and "Nov 20" not in out["said"]


def test_a_repeat_after_an_undo_that_left_a_part_says_which_was_left(m):
    built(m, m.he_says("Pine Lodge Nov 20 to 22 and Dec 8 to 10"), *[
        change("gmail", "add", "Pine Lodge", "", a, b) for a, b in (
            ("2026-11-20", "2026-11-22"), ("2026-12-08", "2026-12-10"))])
    next(e for e in m.gmail.events.values() if e["start"].get("date") == "2026-12-08").update(etag='"edited"')
    mid = m.he_says("undo that")
    assert undo(m, "last", mid)["status"] == "undone"
    out = undo(m, "last", mid)["said"]
    assert "already done" in out and "Undone, except Tue Dec 8" in out and "Nothing more was undone" in out, out

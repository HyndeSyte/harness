"""0.24.7, the change that supersedes #117: the plain line survives expiry, its in-flight mark has a lease, and the
copies sent again for one quote are capped.

1. A plain line is dropped before it goes only when he acted or the request was replaced (approved, replaced,
   declined). One whose proposal ran out still goes, saying it ran out before it could be shown with his words,
   naming the change the same way; until it reaches him it counts as owner_unreachable.
2. A line marked in flight ("sending") carries when it was marked. At start, or once that is older than the lease,
   it goes back to owed and is sent again (under its same key, so the link never posts it twice); while it waits it
   counts as owner_unreachable.
3. All the parts of one quote together are sent again at most 6 times; past that the card is given up and he gets
   the plain line instead.
All names and ids invented.
"""
import json
import re
from datetime import timedelta

import pytest

from harness import outbox as outbox_mod
from harness.ledger import iso
from harness.outbox import Outbox
from test_cards_round2 import _shown
from test_one_card_per_ask import SUNDAYS, _approve_cards, _handed_over_late, _weekly, _moves, _starts, m  # noqa: F401
from test_cards_never_silent import LONG, _proposal, _told_and_kept, _unshown
from test_cards_never_silent_round1 import WORDS, Link, _flush, _restart, _rows
from test_cards_never_silent_round2 import _dms_refused, _he_writes, _mark
from test_plain_commands import plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

RAN_OUT = "The change you asked for ran out before it could be shown with your words, so nothing was changed: "
UNSHOWN = "The change you asked for couldn't be shown with your words, so nothing was changed."


@pytest.fixture(autouse=True)
def lease_clock(monkeypatch):
    """A lease's age follows the test's clock (in the App it is the process's monotonic clock)."""
    monkeypatch.setattr(Outbox, "mono", lambda self: self.ledger.now().timestamp())


def _ran_out_lines(m):
    return [c for c in sorted(m.link.cards) if RAN_OUT in _shown(m.link.cards[c]["text"])]


def _unreachable(m):
    m.c._count_unshown()
    return m.c.handovers.health().get("owner_unreachable", 0)


# -- 1. expiry never drops the plain line ------------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["refused_for_good", "down"])
def test_dms_refused_past_the_proposals_expiry_then_working_again_delivers_that_line_exactly_once(m, monkeypatch, how):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    refused = link.script
    if how == "down":                                              # an outage: the line waits, owed
        link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else refused(op, kind, text)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 3)
    pid = _proposal(m)["id"]
    assert not _unshown(m) and _mark(m, pid)["notice"] == ("failed" if how == "refused_for_good" else "owed")
    m.clock.t += timedelta(hours=13)                               # past the proposal's time, his DMs still refused
    _flush(m, 2)
    assert _proposal(m)["state"] == "expired"
    assert not _unshown(m) and not _ran_out_lines(m)
    assert m.ledger.get_meta(f"calendar_change_unshown:{pid}") is not None    # never dropped
    assert _mark(m, pid)["notice"] in ("owed", "failed")
    if how == "refused_for_good":
        assert _unreachable(m) == 1                                # Cain still knows he wasn't reached
    link.script = lambda op, kind, text: None                      # his DMs work again
    _he_writes(m)
    _flush(m, 6)
    if how == "down":
        # Round 1 of its review: a line already tried under its key keeps its words there (never rewritten under a
        # key already tried), so the line he gets is the one first tried, exactly once.
        assert not _ran_out_lines(m)
        told = [c for c in sorted(m.link.cards) if UNSHOWN in _shown(m.link.cards[c]["text"])]
        assert len(told) == 1
        assert _shown(m.link.cards[told[0]]["text"]).endswith(_shown(m.ledger.outbox_row(
            _mark(m, pid)["notice_row"])["text"]))
        assert _mark(m, pid)["notice"] == "delivered" and not _unreachable(m)
        return
    told = _ran_out_lines(m)
    assert len(told) == 1 and not _unshown(m)                      # exactly once, worded as ran out
    note = m.link.cards[told[0]]
    assert note["rows"] == [] and note["kind"] == "reply"
    line = json.loads(m.ledger.get_meta(f"calendar_change_summary:{pid}"))[0]
    assert _shown(line) in _shown(note["text"])                    # naming the change as the line always did
    assert "kept for Cain" not in _shown(note["text"])
    assert _mark(m, pid)["notice"] == "delivered" and not _unreachable(m)
    assert not _approve_cards(m) and _starts(m, ids) == ["16:10"] * 12
    _he_writes(m)
    with m.ledger.tx() as db:
        m.ledger.enqueue(chat_id=note and _rows(m, "card")[0]["chat_id"], kind="reply", text="And another.", db=db)
    _flush(m, 4)
    assert len(_ran_out_lines(m)) == 1                             # never twice


def test_a_card_found_dead_only_after_its_proposal_ran_out_still_tells_him(m, monkeypatch):
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    monkeypatch.setattr(Outbox, "tell_unshown", lambda self: 0)    # the card's death not seen yet
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 2)
    m.clock.t += timedelta(hours=13)
    _flush(m, 1)
    pid = _proposal(m)["id"]
    assert _proposal(m)["state"] == "expired"
    monkeypatch.undo()
    Link(m, monkeypatch).script = lambda op, kind, text: None
    _flush(m, 3)
    assert len(_ran_out_lines(m)) == 1 and _mark(m, pid)["notice"] == "delivered"


@pytest.mark.parametrize("how", ["approved", "replaced", "declined"])
def test_only_his_own_act_or_a_newer_request_drops_the_line(m, monkeypatch, how):
    """The other side of fix 1, as before: approved, replaced or declined, no line, even once it is also past its time."""
    from harness import approvals
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    words = link.script
    link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else words(op, kind, text)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 2)
    pid = _proposal(m)["id"]
    with m.ledger.tx() as db:
        if how == "approved":
            db.execute("UPDATE proposals SET state='approved' WHERE id=?", (pid,))
            db.execute("UPDATE approvals SET consumed_at=?, outcome='approved' WHERE proposal_id=?",
                       (iso(m.ledger.now()), pid))
            m.ledger.transition(_proposal(m)["job_id"], "approved", db=db)      # as Cain's tap would
        elif how == "replaced":
            assert approvals.supersede(m.ledger, pid, db=db)
        else:
            db.execute("UPDATE proposals SET state='declined' WHERE id=?", (pid,))
    m.clock.t += timedelta(hours=13)
    link.script = lambda op, kind, text: None
    _flush(m, 4)
    assert not _unshown(m) and not _ran_out_lines(m) and _mark(m, pid)["notice"] == "dropped"


def _until_the_crash(m):
    """His request handed over and flushed until the App dies just after the line's in-flight mark."""
    with pytest.raises(RuntimeError):
        _handed_over_late(m, LONG, _moves(SUNDAYS))
        for _ in range(4):
            m.clock.t += timedelta(minutes=5)
            m.c.outbox.flush()


# -- 2. the in-flight mark has a lease ---------------------------------------------------------------------------------

@pytest.mark.parametrize("step", ["crash_before", "crash_after"])
def test_a_crash_between_the_mark_and_the_send_then_a_restart_delivers_the_line_once(m, monkeypatch, step):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    refused = link.script
    crashed = []

    def script(op, kind, text):
        if op.startswith("unshown-"):
            if not crashed:
                crashed.append(op)
                return step                                        # the App dies after the mark
            return None
        return refused(op, kind, text)
    link.script = script
    _until_the_crash(m)
    pid = _proposal(m)["id"]
    mark = _mark(m, pid)
    assert mark["notice"] == "sending" and mark["sending_at"] == iso(m.ledger.now())   # the mark carries a time
    m.clock.t += timedelta(seconds=outbox_mod.LEASE_S)
    assert _unreachable(m) == 1                                    # in flight past its lease: counted
    _restart(m)
    _flush(m, 4)
    _told_and_kept(m, ids)                                         # once
    assert [c for c in link.calls if c and c.startswith("unshown-")] == [f"unshown-{pid}"] * 2   # its same key
    assert _mark(m, pid)["notice"] == "delivered" and "lapsed" not in _mark(m, pid)
    assert not _unreachable(m)


def test_a_mark_older_than_its_lease_goes_back_to_owed_without_a_restart(m, monkeypatch):
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    refused = link.script
    link.script = lambda op, kind, text: "crash_before" if op.startswith("unshown-") else refused(op, kind, text)
    _until_the_crash(m)
    pid = _proposal(m)["id"]
    row = _mark(m, pid)["notice_row"]
    with m.ledger.tx() as db:                                      # its row waiting, so only the lease brings it back
        db.execute("UPDATE outbox SET not_before=? WHERE id=?", (iso(m.ledger.now() + timedelta(days=1)), row))
    link.script = lambda op, kind, text: None
    m.clock.t += timedelta(seconds=outbox_mod.LEASE_S - 60)
    m.c.outbox.flush()
    assert _mark(m, pid)["notice"] == "sending" and not _unshown(m)   # inside its lease: left alone
    m.clock.t += timedelta(seconds=61)
    assert outbox_mod.Outbox._lapse(m.c.outbox) == 1
    mark = _mark(m, pid)
    assert mark["notice"] == "owed" and mark["lapsed"] and _unreachable(m) == 1   # counted until it is delivered
    m.c.outbox.flush()
    assert len(_unshown(m)) == 1 and _mark(m, pid)["notice"] == "delivered" and not _unreachable(m)


# -- 3. the copies sent again for one quote are capped ----------------------------------------------------------------

def test_several_unknown_parts_in_one_quote_stay_within_the_cap(m, monkeypatch):
    """Round 1 of its review: the cap is on rounds of sending again (a part and every part after it), 3 per quote."""
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    m.link.up = False
    _handed_over_late(m, WORDS, _moves(SUNDAYS))
    parts = _rows(m)
    assert len(parts) >= 3
    heads = tuple(f"outbox-{p['id']}-" for p in parts)
    # Every part is posted and then lost by the link until it has been sent again three times: three rounds go on the
    # first part alone, so the second part's first loss would be a fourth round.
    link.script = lambda op, kind, text: "lose_after" if op.startswith(heads) and not op.endswith("-again3") else None
    m.link.up = True
    _flush(m, 40)
    again = {c for c in link.calls if c and c.startswith(heads) and re.search(r"-again\d+$", c)}
    assert again == {f"outbox-{parts[0]['id']}-{parts[0]['created_at']}-again{n}" for n in (1, 2, 3)}
    assert int(m.ledger.get_meta(f"quote_rounds:{parts[0]['id']}")) == Outbox.ROUNDS_MAX
    assert not _approve_cards(m)                                   # past the cap: no card,
    told = [c for c in sorted(m.link.cards) if "Your message above is incomplete" in _shown(m.link.cards[c]["text"])]
    assert len(told) == 1 and not _unshown(m)                      # the plain line, saying the parts are incomplete
    assert _proposal(m)["state"] == "proposed" and _starts(m, ids) == ["16:10"] * 12

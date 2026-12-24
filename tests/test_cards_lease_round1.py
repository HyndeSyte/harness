"""0.24.7, round 1 of the review of the change that supersedes #117.

1. A plain line's words are never changed under a key already tried. Only a line never marked in flight is worded as
   ran out; one already tried keeps its words and its key, so a send whose outcome wasn't heard is settled under its
   original key first, and the link answering with the post it made closes it.
2. The in-flight mark is fenced: each carries an attempt token, every outcome is a compare-and-set on it, and a stale
   outcome is ignored except as evidence of delivery. A send to the link gives up (and is aborted) well inside the
   lease.
3. A request whose card he never saw gets no "That offer expired": its ran-out line is the only message.
4. What is capped is rounds of sending his words again (a part and every part after it), 3 per quote; past that, the
   plain line, saying the parts above are incomplete when some are already posted.
5. owner_unreachable counts each line once, whatever state it passes through, until it is delivered.
All names and ids invented.
"""
import json
from datetime import timedelta

import pytest

from harness import outbox as outbox_mod, render
from harness.outbox import Outbox
from test_cards_round2 import BOB, _shown
from test_one_card_per_ask import SUNDAYS, _approve_cards, _handed_over_late, _weekly, _moves, _starts, m  # noqa: F401
from test_cards_never_silent import LONG, _proposal
from test_cards_never_silent_round1 import Link, _flush, _restart, _rows
from test_cards_never_silent_round2 import _dms_refused, _he_writes, _mark
from test_plain_commands import plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

UNSHOWN = "The change you asked for couldn't be shown with your words, so nothing was changed."
RAN_OUT = "The change you asked for ran out before it could be shown with your words, so nothing was changed: "
INCOMPLETE = "Your message above is incomplete"
OFFER_EXPIRED = "That offer expired"
FOUR = (f"move my pottery class to 5:25 on every sunday through january ({BOB}) " * 80).strip()


@pytest.fixture(autouse=True)
def lease_clock(monkeypatch):
    """A lease's age follows the test's clock (in the App it is the process's monotonic clock)."""
    monkeypatch.setattr(Outbox, "mono", lambda self: self.ledger.now().timestamp())


def _posted(m):
    """Every message the link posted, in order, as he reads it."""
    return [_shown(m.link.cards[c]["text"]) for c in sorted(m.link.cards)]


def _unreachable(m):
    m.c._count_unshown()
    assert m.c.status_box["owner_unreachable"] == (m.c.handovers.health().get("owner_unreachable") or None)
    return m.c.handovers.health().get("owner_unreachable", 0)


# -- 1. never rewritten under a key already tried ----------------------------------------------------------------------

def test_the_link_posted_the_original_then_a_crash_expiry_and_restart_settle_it_under_its_key(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    refused = link.script
    tried = []

    def script(op, kind, text):
        if op.startswith("unshown-"):
            tried.append(op)
            return "crash_after" if len(tried) == 1 else None      # posted, then the App died before it heard
        return refused(op, kind, text)
    link.script = script
    with pytest.raises(RuntimeError):
        _handed_over_late(m, LONG, _moves(SUNDAYS))
        for _ in range(4):
            m.clock.t += timedelta(minutes=5)
            m.c.outbox.flush()
    pid = _proposal(m)["id"]
    row = _mark(m, pid)["notice_row"]
    first = m.ledger.outbox_row(row)["text"]
    assert _mark(m, pid)["notice"] == "sending"
    assert len(_posted(m)) == 1 and UNSHOWN in _posted(m)[0]       # the link posted the original
    m.clock.t += timedelta(hours=13)                               # past the proposal's time while it was down
    _restart(m)
    _flush(m, 4)
    assert _proposal(m)["state"] == "expired"
    assert [c for c in link.calls if c and c.startswith("unshown-")] == [f"unshown-{pid}"] * 2   # its original key
    posted = _posted(m)
    assert len(posted) == 1 and UNSHOWN in posted[0]               # exactly one message reaches him
    assert not any(OFFER_EXPIRED in p or RAN_OUT in p for p in posted)
    after = m.ledger.outbox_row(row)
    assert after["text"] == first and after["state"] == "sent"     # its words as they were posted: defined
    assert m.link.cards[after["message_id"]]["text"] == m.link.cards[sorted(m.link.cards)[0]]["text"]
    assert _mark(m, pid)["notice"] == "delivered" and not _unreachable(m)
    assert _starts(m, ids) == ["16:10"] * 12


# -- 2. the lease is fenced --------------------------------------------------------------------------------------------

def test_a_send_that_outlives_its_lease_and_then_fails_leaves_the_line_delivered(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    refused = link.script
    seen = []

    def script(op, kind, text):
        if not op.startswith("unshown-"):
            return refused(op, kind, text)
        seen.append(op)
        if len(seen) == 1:
            # The first send hangs past its lease; meanwhile the lease is taken back and the replacement confirms
            # delivery under the same key. Then the first send's answer comes: a failure.
            m.clock.t += timedelta(seconds=outbox_mod.LEASE_S + 1)
            assert _unreachable(m) == 1                            # in flight past its lease: counted
            m.c.outbox.flush()
            assert _mark(m)["notice"] == "delivered"
            return "down"
        return None
    link.script = script
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 4)
    pid = _proposal(m)["id"]
    assert seen == [f"unshown-{pid}"] * 2
    row = m.ledger.outbox_row(_mark(m, pid)["notice_row"])
    assert row["state"] == "sent" and row["message_id"]            # the late failure undid nothing
    mark = _mark(m, pid)
    assert mark["notice"] == "delivered" and "attempt" not in mark and "unreachable" not in mark
    assert not _unreachable(m)
    assert sum(UNSHOWN in p for p in _posted(m)) == 1
    assert any(e["kind"] == "unshown_notice" and json.loads(e["detail"]).get("stale")
               for e in m.ledger.db.execute("SELECT kind, detail FROM events").fetchall())
    _flush(m, 3)
    assert sum(UNSHOWN in p for p in _posted(m)) == 1 and _starts(m, ids) == ["16:10"] * 12


def test_a_late_success_counts_as_delivery(m, monkeypatch):
    """A stale answer is ignored except as evidence of delivery: a late success marks the line delivered."""
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    refused = link.script
    seen = []

    def script(op, kind, text):
        if not op.startswith("unshown-"):
            return refused(op, kind, text)
        seen.append(op)
        if len(seen) == 1:
            m.clock.t += timedelta(seconds=outbox_mod.LEASE_S + 1)
            link.script = lambda *a: "down"                        # the replacement can't get through
            m.c.outbox.flush()
            assert _mark(m)["notice"] == "owed"
            link.script = script
            return None                                            # then the first send's answer: posted
        return None
    link.script = script
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 1)
    pid = _proposal(m)["id"]
    assert _mark(m, pid)["notice"] == "delivered" and not _unreachable(m)
    _flush(m, 3)
    assert sum(UNSHOWN in p for p in _posted(m)) == 1


# -- 3. one message for a request he never saw -------------------------------------------------------------------------

def test_dms_refused_across_expiry_then_working_send_exactly_one_message(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 3)
    pid = _proposal(m)["id"]
    assert _mark(m, pid)["notice"] == "failed" and _posted(m) == []
    m.clock.t += timedelta(hours=13)                               # past its time, his DMs still refused
    _flush(m, 3)
    assert _proposal(m)["state"] == "expired" and _posted(m) == []
    assert m.ledger.db.execute("SELECT 1 FROM events WHERE kind='expired_unshown'").fetchone()
    link.script = lambda op, kind, text: None                      # working again
    _he_writes(m)
    _flush(m, 6)
    posted = _posted(m)
    assert len(posted) == 1 and posted[0].startswith(RAN_OUT)      # exactly one message, the ran-out line
    line = json.loads(m.ledger.get_meta(f"calendar_change_summary:{pid}"))[0]
    assert _shown(line) in posted[0]
    assert not _approve_cards(m) and _starts(m, ids) == ["16:10"] * 12
    assert not _unreachable(m)


def test_a_card_he_saw_still_says_that_offer_expired(m, monkeypatch):
    _weekly(m, SUNDAYS)
    Link(m, monkeypatch)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 3)
    assert len(_approve_cards(m)) == 1
    m.clock.t += timedelta(hours=13)
    _flush(m, 3)
    assert any(OFFER_EXPIRED in p for p in _posted(m))


# -- 4. rounds, not messages -------------------------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["unknown_alone", "after_every_part_posted"])
def test_a_four_part_quote_with_part_one_failing_twice_gets_its_card_on_the_third_round(m, monkeypatch, how):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    m.link.up = False
    _handed_over_late(m, FOUR, _moves(SUNDAYS))
    parts = _rows(m)
    assert len(parts) == 4
    first = f"outbox-{parts[0]['id']}-{parts[0]['created_at']}"
    card = _rows(m, "card")[0]
    if how == "unknown_alone":
        # Part 1 posted and then lost by the link twice; the third try is confirmed.
        link.script = lambda op, kind, text: "lose_after" if op in (first, first + "-again1") else None
        m.link.up = True
        _flush(m, 10)
    else:
        # Every part posted, then part 1 found unconfirmed just before the card, twice: each a round of four.
        hold = [True]
        cop = f"outbox-{card['id']}-{card['created_at']}"
        link.script = lambda op, kind, text: "down" if op == cop and hold[0] else None
        m.link.up = True
        for _ in range(2):
            for _ in range(6):
                _flush(m)
                if all(r["state"] == "sent" for r in _rows(m)):
                    break
            assert all(r["state"] == "sent" and r["message_id"] for r in _rows(m))
            with m.ledger.tx() as db:
                db.execute("UPDATE outbox SET message_id=NULL WHERE id=?", (parts[0]["id"],))
            _flush(m)
        hold[0] = False
        _flush(m, 10)
    assert int(m.ledger.get_meta(f"quote_rounds:{parts[0]['id']}")) == 2
    cards = _approve_cards(m)
    assert len(cards) == 1                                         # its card, on the third round
    rows = _rows(m)
    assert all(r["state"] == "sent" and r["message_id"] for r in rows)
    assert m.link.cards[cards[0]]["after"] == rows[-1]["message_id"]
    assert _starts(m, ids) == ["16:10"] * 12


def test_past_three_rounds_the_plain_line_says_the_parts_above_are_incomplete(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    m.link.up = False
    _handed_over_late(m, FOUR, _moves(SUNDAYS))
    parts = _rows(m)
    second = f"outbox-{parts[1]['id']}-{parts[1]['created_at']}"
    link.script = lambda op, kind, text: "lose_after" if op.startswith(second) else None   # part 2 never confirmed
    m.link.up = True
    _flush(m, 30)
    assert int(m.ledger.get_meta(f"quote_rounds:{parts[0]['id']}")) == Outbox.ROUNDS_MAX
    assert m.ledger.outbox_row(parts[1]["id"])["state"] == "dead"
    assert not _approve_cards(m)
    told = [p for p in _posted(m) if INCOMPLETE in p]
    assert len(told) == 1
    assert "no approval card will follow" in told[0] and "nothing was changed" in told[0]
    assert _posted(m)[-1] == told[0]                               # below the parts he has
    line = json.loads(m.ledger.get_meta(f"calendar_change_summary:{_proposal(m)['id']}"))[0]
    assert _shown(line) in told[0]
    assert _proposal(m)["state"] == "proposed" and _starts(m, ids) == ["16:10"] * 12


def test_the_plain_lines_name_no_button_the_link_refuses():
    for words in (Outbox.UNSHOWN, Outbox.EXPIRED, Outbox.PARTIAL, Outbox.PARTIAL_EXPIRED):
        text = render.fit(words.format(line="Move the pottery workshop to 5:25 PM, Sun Dec 6"))
        assert outbox_mod.refused_spans(text, ()) == [] and "—" not in text


# -- 5. owner_unreachable counts each line once --------------------------------------------------------------------------

def test_owner_unreachable_stays_one_through_past_lease_owed_and_sent_again_then_clears(m, monkeypatch):
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    refused = link.script
    link.script = lambda op, kind, text: "crash_before" if op.startswith("unshown-") else refused(op, kind, text)
    with pytest.raises(RuntimeError):
        _handed_over_late(m, LONG, _moves(SUNDAYS))
        for _ in range(4):
            m.clock.t += timedelta(minutes=5)
            m.c.outbox.flush()
    pid = _proposal(m)["id"]
    assert _mark(m, pid)["notice"] == "sending" and _unreachable(m) == 0     # inside its lease
    m.clock.t += timedelta(seconds=outbox_mod.LEASE_S)
    assert _unreachable(m) == 1                                    # past its lease
    link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else refused(op, kind, text)
    m.c.outbox.flush()                                             # taken back, sent again, down: owed
    assert _mark(m, pid)["notice"] == "owed" and _unreachable(m) == 1
    m.clock.t += timedelta(minutes=30)
    m.c.outbox.flush()
    assert _mark(m, pid)["notice"] == "owed" and _unreachable(m) == 1
    link.script = lambda op, kind, text: "refuse" if op.startswith("unshown-") else refused(op, kind, text)
    m.clock.t += timedelta(minutes=30)
    m.c.outbox.flush()                                             # refused for good: failed
    assert _mark(m, pid)["notice"] == "failed" and _unreachable(m) == 1
    link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else None
    m.clock.t += timedelta(minutes=1)
    _he_writes(m)
    m.clock.t += timedelta(minutes=5)
    m.c.outbox.flush()                                             # brought back under a fresh key, still down
    assert _mark(m, pid)["notice"] == "owed" and _mark(m, pid)["again"] == 1 and _unreachable(m) == 1
    link.script = lambda op, kind, text: None
    m.clock.t += timedelta(minutes=30)
    m.c.outbox.flush()
    assert _mark(m, pid)["notice"] == "delivered" and _unreachable(m) == 0     # delivered: clear
    assert m.c.status_box["owner_unreachable"] is None


def test_owner_unreachable_holds_when_a_refused_line_is_owed_again_until_it_is_delivered(m, monkeypatch):
    """Counted by line, not by state: a line refused for good and brought back as owed (never in flight past a lease)
    still hasn't reached him."""
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 3)
    pid = _proposal(m)["id"]
    assert _mark(m, pid)["notice"] == "failed" and _unreachable(m) == 1
    link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else None
    m.clock.t += timedelta(minutes=1)
    _he_writes(m)
    _flush(m)
    mark = _mark(m, pid)
    assert mark["notice"] == "owed" and mark["again"] == 1 and "lapsed" not in mark
    assert _unreachable(m) == 1
    link.script = lambda op, kind, text: None
    _flush(m, 3)
    assert _mark(m, pid)["notice"] == "delivered" and _unreachable(m) == 0

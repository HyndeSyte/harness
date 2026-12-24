"""0.24.7, the follow-up to #115's last review: a request whose card can't be shown with his words never vanishes.

1. When a part of his quoted words, or the card that waits on them, is dead for good, the card is never posted (as
   before), and he gets one plain line instead, with no buttons: the change he asked for couldn't be shown with his
   words, so nothing was changed, naming the change in one line, and that it's kept for Cain to bring back. The
   proposal stays unapproved and is marked, on the records and on /health, for Cain.
2. A restart after some parts of his words went out and before the card is posted never leaves the card unsent: the
   card goes as a reply to the last part. A part the link remembers is never posted again; one whose record the link
   lost is sent again, marked so (round 1 of #117's review: a part not confirmed sent never counts as sent; the
   tests for that, and the rest of that round, are in test_cards_never_silent_round1.py).
All names and ids invented.
"""
import json
from datetime import timedelta

import pytest

from harness.cain_relay import LinkError
from harness.outbox import Outbox
from test_cards_round2 import BOB, _quotes, _shown
from test_one_card_per_ask import SUNDAYS, _approve_cards, _handed_over_late, _weekly, _moves, _starts, m  # noqa: F401
from test_plain_commands import plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

LONG = (f"move the pottery workshop to 5:25 on every sunday through january ({BOB}) " * 30).strip()


def _unshown(m):
    return [cid for cid in sorted(m.link.cards)
            if "couldn't be shown with your words" in _shown(m.link.cards[cid]["text"])]


def _later(m, n=3):
    for _ in range(n):
        m.clock.t += timedelta(minutes=5)
        m.c.tick()


def _proposal(m):
    return m.ledger.db.execute("SELECT * FROM proposals ORDER BY created_at DESC LIMIT 1").fetchone()


def _told_and_kept(m, ids):
    told = _unshown(m)
    assert len(told) == 1                                          # one line, once, however many flushes
    note = m.link.cards[told[0]]
    assert note["rows"] == [] and note["kind"] == "reply"          # a plain line, nothing to tap
    text = _shown(note["text"])
    assert text.startswith("The change you asked for couldn't be shown with your words, so nothing was changed. "
                           "It's kept for Cain to bring back: ")
    line = json.loads(m.ledger.get_meta(f"calendar_change_summary:{_proposal(m)['id']}"))[0]
    assert _shown(line) in text and "\n" not in text               # the card's change line, on the one line
    assert not _approve_cards(m)                                   # never an Approve without his words
    p = _proposal(m)
    assert p["state"] == "proposed"                                # kept unapproved
    mark = json.loads(m.ledger.get_meta(f"calendar_change_unshown:{p['id']}"))
    assert mark["outbox"] and mark["at"]
    assert m.c.status_box["unshown"] == 1 and m.c.handovers.health()["unshown"] == 1   # Cain can see it
    assert _starts(m, ids) == ["16:10"] * 12                       # nothing changed


# -- 1. a request whose card can't go is said, never silent ---------------------------------------------------------

def test_a_part_of_his_words_refused_for_good_tells_him_in_one_plain_line_and_keeps_it_for_cain(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    real = m.link.card

    def words_refused(text, rows, kind, *a, **kw):
        if kind == "alert" and _shown(text).startswith("You said"):
            raise LinkError(400, "Discord refused it")
        return real(text, rows, kind, *a, **kw)
    monkeypatch.setattr(m.link, "card", words_refused)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _later(m)
    _told_and_kept(m, ids)


def test_a_card_refused_for_good_after_his_words_went_tells_him_too(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    real = m.link.card

    def card_refused(text, rows, kind, *a, **kw):
        if rows and kind != "alert" and "Change your calendar" in _shown(text):   # the card with Approve
            raise LinkError(400, "Discord refused it")
        return real(text, rows, kind, *a, **kw)
    monkeypatch.setattr(m.link, "card", card_refused)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _later(m)
    assert _quotes(m)                                              # his words went; the card didn't
    _told_and_kept(m, ids)


# -- 2. a restart part way through his words ------------------------------------------------------------------------

def _link_with_memory(m, monkeypatch):
    """Cain's link as it is: a repeated operation gets the answer it already gave (link/auth.ts SignedOps), never a
    second post. `crash` raises after the link posted that many parts of his words: the App stopped before it heard
    back, so its records still have the part queued. `lost`: operations the link answers as unknown (409)."""
    real = m.link.card
    state = {"ops": {}, "down": True, "crash": None, "posted": 0, "lost": set()}

    def card(text, rows, kind, expires=None, op=None, after=None, role=None, ordinary=None):
        if state["down"]:
            raise LinkError(0, "ConnectionRefusedError")
        if op in state["lost"]:
            raise LinkError(409, "the link couldn't confirm this operation finished")
        if op in state["ops"]:
            return state["ops"][op]
        cid = real(text, rows, kind, expires=expires, op=op, after=after)
        state["ops"][op] = cid
        if kind == "alert":
            state["posted"] += 1
            if state["posted"] == state["crash"]:
                if state.get("lose"):
                    state["lost"].add(op)                          # and the link lost its record of it
                raise RuntimeError("power cut")
        return cid
    monkeypatch.setattr(m.link, "card", card)
    return state


def _restart(m):
    """The App starts again on its records as they are: a new outbox, the same ledger."""
    m.c.outbox = Outbox(m.ledger, m.c.discord_chat, sleep=lambda s: None, tz=m.c.base_config.timezone)
    _later(m, 4)


@pytest.mark.parametrize("lose", [False, True], ids=["link-remembers", "link-lost-its-record"])
def test_a_restart_after_some_parts_went_out_never_posts_them_again_and_the_card_still_goes(m, monkeypatch, lose):
    ids = _weekly(m, SUNDAYS)
    words = (f"move the pottery workshop to 5:25 on every sunday through january ({BOB}) " * 60).strip()
    link = _link_with_memory(m, monkeypatch)
    link["lose"] = lose
    _handed_over_late(m, words, _moves(SUNDAYS))                   # queued while the link is down
    parts = m.ledger.db.execute("SELECT id FROM outbox WHERE kind='quote' ORDER BY id").fetchall()
    assert len(parts) >= 3 and not _quotes(m)
    link["down"], link["crash"] = False, 2
    m.clock.t += timedelta(minutes=5)
    with pytest.raises(RuntimeError):
        m.c.outbox.flush()                                         # part 2 went out; the App stopped before it knew
    assert len(_quotes(m)) == 2 and not _approve_cards(m)
    _restart(m)
    above = [c for c in sorted(m.link.cards) if m.link.cards[c]["kind"] == "alert"
             and "You said" in _shown(m.link.cards[c]["text"])]
    again = [c for c in above if "(sent again)" in _shown(m.link.cards[c]["text"])]
    # Each part once when the link remembers; when it lost its record of part 2, that part goes once more, marked.
    assert len(above) == len(parts) + lose and len(again) == lose
    if lose:
        assert "part 2 of" in _shown(m.link.cards[again[0]]["text"])
    cards = _approve_cards(m)
    assert len(cards) == 1 and min(cards) > max(above)             # the card, never left unsent
    last = m.ledger.outbox_row(parts[-1]["id"])["message_id"]
    assert m.link.cards[cards[0]]["after"] == last                 # a reply to the last part of his words
    assert not _unshown(m)
    m.tap("Approve")
    assert _starts(m, ids) == ["17:25"] * 12

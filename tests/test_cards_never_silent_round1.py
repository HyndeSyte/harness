"""0.24.7, round 1 of #117's review: a request whose card can't be shown is said, never silent, and nothing is ever
approved against words he didn't see.

1. A part of his quoted words the link answers "unknown" (409: it lost its record of that send) is never taken as
   sent. It goes again under a fresh operation key, its first line marked "(sent again)"; a card with Approve is posted
   only once every part above it was confirmed sent with a real message id. If the second send is refused for good,
   he gets the one plain line and the proposal is kept, unapproved, marked unshown.
2. The "Delayed: written ..." line is never left off: every change card is measured with room kept for it, and it is
   always added when the delay applies.
3. The plain line is queued with the unshown mark, in one transaction, under an operation key made from the proposal
   (`unshown-<proposal>`), so a crash at any step tells him exactly once; it goes only while the proposal still
   waits on him (not replaced, declined or run out).
4. A plain line refused for good, or aged out, shows as `owner_unreachable` on /health and the status page, apart
   from the `unshown` count.
All names and ids invented.
"""
import json
import queue
import random
from datetime import datetime, timedelta

import pytest

from harness import approvals, render
from harness.cain_relay import LinkError
from harness.outbox import Outbox
from test_cards_round2 import BOB, _shown
from test_one_card_per_ask import FRIDAYS, _approve_cards, _handed_over_late, _lab, _moves, _starts, m  # noqa: F401
from test_cards_never_silent import LONG, _proposal, _told_and_kept, _unshown
from test_plain_commands import plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

WORDS = (f"move the lab elective to 1:15 on every friday through january ({BOB}) " * 60).strip()


def _parts(m):
    """His words as the link posted them, in order (a Delayed line or a "(sent again)" mark included)."""
    return [c for c in sorted(m.link.cards) if m.link.cards[c]["kind"] == "alert"
            and "You said" in _shown(m.link.cards[c]["text"])]


def _rows(m, kind="quote"):
    return m.ledger.db.execute("SELECT * FROM outbox WHERE kind=? ORDER BY id", (kind,)).fetchall()


def _op(row):
    return f"outbox-{row['id']}-{row['created_at']}"


def _restart(m):
    m.c.outbox = Outbox(m.ledger, m.c.discord_chat, sleep=lambda s: None, tz=m.c.base_config.timezone)


def _flush(m, n=1):
    for _ in range(n):
        m.clock.t += timedelta(minutes=5)
        m.c.tick()


class Link:
    """Cain's link as it is (link/auth.ts SignedOps): an operation it remembers gets the answer it gave, never a second
    post; one it lost (`lost`) is answered 409 whether or not it posted. `script`: a function of (op, kind, text) that
    may return "refuse" (400, for good), "down" (retried), "crash_before" or "crash_after" (the App dies before the
    link posts, or after it posted and before the App heard back), "lose_before" or "lose_after" (409, the link having
    posted nothing, or having posted and then lost its record). `check` is called just before an Approve card posts."""

    def __init__(self, m, monkeypatch):
        self.m, self.real = m, m.link.card
        self.ops, self.lost, self.calls = {}, set(), []
        self.script = lambda op, kind, text: None
        self.check = None
        monkeypatch.setattr(m.link, "card", self.card)

    def card(self, text, rows, kind, expires=None, op=None, after=None):
        self.calls.append(op)
        if op in self.lost:
            raise LinkError(409, "the link couldn't confirm this operation finished")
        if op in self.ops:
            return self.ops[op]
        what = self.script(op, kind, text)
        if what == "refuse":
            raise LinkError(400, "Discord refused it")
        if what == "down":
            raise LinkError(0, "ConnectionRefusedError")
        if what == "crash_before":
            raise RuntimeError("power cut")
        if what == "lose_before":
            self.lost.add(op)
            raise LinkError(409, "the link couldn't confirm this operation finished")
        if self.check and any(c["label"] == "Approve" for r in rows for c in r.get("components", [])):
            self.check(after)
        cid = self.real(text, rows, kind, expires=expires, op=op, after=after)
        self.ops[op] = cid
        if what == "lose_after":
            self.lost.add(op)
            raise LinkError(409, "the link couldn't confirm this operation finished")
        if what == "crash_after":
            raise RuntimeError("power cut")
        return cid


def _confirmed_above(m, after):
    """The hard rule, read from the records and the link at the moment an Approve card would post: every part of his
    words above it was confirmed sent with a real message id the link did post, and it replies to the last of them."""
    rows = _rows(m)
    assert rows, "an Approve card under his words with no words above it"
    for r in rows:
        assert r["state"] == "sent" and r["message_id"], f"part {r['id']} not confirmed sent"
        assert r["message_id"] in m.link.cards and m.link.cards[r["message_id"]]["kind"] == "alert"
    assert after == rows[-1]["message_id"]
    n = len(rows)
    for i in range(1, n + 1):                                      # every part of his words is out
        assert any(f"part {i} of {n}" in _shown(m.link.cards[c]["text"]) for c in _parts(m))


# -- 1. an "unknown" part is never taken as sent -----------------------------------------------------------------------

@pytest.mark.parametrize("which", [0, 1], ids=["first-part", "middle-part"])
def test_a_part_the_link_answers_unknown_that_never_went_out_is_sent_again_before_any_approve(m, monkeypatch, which):
    ids = _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    link.check = lambda after: _confirmed_above(m, after)
    m.link.up = False
    _handed_over_late(m, WORDS, _moves(FRIDAYS))                   # queued while the link is down
    parts = _rows(m)
    assert len(parts) >= 3
    gone = _op(parts[which])
    link.script = lambda op, kind, text: "lose_before" if op == gone else None   # it never went out
    m.link.up = True
    m.clock.t += timedelta(minutes=5)
    m.c.outbox.flush()
    assert not _approve_cards(m)                                   # no Approve while a part is unconfirmed
    row = m.ledger.outbox_row(parts[which]["id"])
    assert row["state"] == "queued" and row["message_id"] is None  # never counted as sent
    assert not any(f"part {which + 1} of" in _shown(m.link.cards[c]["text"]) for c in _parts(m))
    _flush(m, 2)
    again = [c for c in _parts(m) if "(sent again)" in _shown(m.link.cards[c]["text"])]
    assert len(again) == 1 and f"part {which + 1} of {len(parts)}" in _shown(m.link.cards[again[0]]["text"])
    assert f"{_op(parts[which])}-again1" in link.calls             # under a fresh operation key
    cards = _approve_cards(m)
    assert len(cards) == 1 and min(cards) > max(_parts(m))
    assert m.link.cards[cards[0]]["after"] == m.ledger.outbox_row(parts[-1]["id"])["message_id"]
    assert not _unshown(m)
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15"] * 12


def test_a_part_resent_after_unknown_and_then_refused_for_good_tells_him_and_keeps_it(m, monkeypatch):
    ids = _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    m.link.up = False
    _handed_over_late(m, LONG, _moves(FRIDAYS))
    part = _rows(m)[0]
    link.script = lambda op, kind, text: ("lose_before" if op == _op(part) else
                                          "refuse" if op.startswith(_op(part) + "-again") else None)
    m.link.up = True
    _flush(m, 3)
    assert f"{_op(part)}-again1" in link.calls
    assert m.ledger.outbox_row(part["id"])["state"] == "dead"
    _told_and_kept(m, ids)


def test_a_part_marked_sent_with_no_message_id_is_never_taken_as_confirmed(m):
    """Records an earlier build could leave (a part marked sent with no message id): the card waits, the part goes
    again, and only then the card, as a reply to it."""
    with m.ledger.tx() as db:
        part = m.ledger.enqueue(chat_id=1, kind="quote", text="You said: “move it”", db=db)
        card = m.ledger.enqueue(chat_id=1, kind="card", text="<b>Change your calendar?</b> x", db=db,
                                buttons=[[("Approve", "a:x")]])
        m.ledger.set_meta(f"outbox_after:{card}", json.dumps([part]), db)
        db.execute("UPDATE outbox SET state='sent', message_id=NULL WHERE id=?", (part,))
    m.c.outbox.flush()
    assert m.ledger.outbox_row(card)["state"] == "queued" and not m.link.cards
    m.clock.t += timedelta(minutes=1)                              # round 2: a resend waits its backoff
    m.c.outbox.flush()
    m.c.outbox.flush()
    mid = m.ledger.outbox_row(part)["message_id"]
    assert mid and "(sent again)" in _shown(m.link.cards[mid]["text"])
    assert m.link.cards[m.ledger.outbox_row(card)["message_id"]]["after"] == mid


def test_a_card_whose_words_list_no_part_is_never_posted(m):
    with m.ledger.tx() as db:
        card = m.ledger.enqueue(chat_id=1, kind="card", text="<b>Change your calendar?</b> x", db=db,
                                buttons=[[("Approve", "a:x")]])
        m.ledger.set_meta(f"outbox_after:{card}", "[]", db)        # nothing to reply to
    m.c.outbox.flush()
    assert not m.link.cards and m.ledger.outbox_row(card)["state"] == "dead"


STEPS = ("ok",) * 10 + ("refuse", "down", "crash_before", "crash_after", "lose_before", "lose_after") * 2


@pytest.mark.parametrize("seed", range(40))
def test_no_approve_card_is_ever_posted_unless_every_part_above_it_is_confirmed(m, monkeypatch, seed):
    """Property: across random sequences of sent, refused for good, unknown (posted or not) and restarts (before or
    after the link posted), an Approve card posts only with every part of his words confirmed above it; and the
    request is never silent: the card went, or he was told (or, the line refused too, the supervisor sees it)."""
    rng = random.Random(seed)
    _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    posted = []
    link.check = lambda after: (_confirmed_above(m, after), posted.append(after))
    m.link.up = False
    _handed_over_late(m, WORDS if seed % 2 else LONG, _moves(FRIDAYS))
    m.link.up = True
    link.script = lambda op, kind, text: (lambda s: None if s == "ok" else s)(rng.choice(STEPS))
    for _ in range(80):
        m.clock.t += timedelta(minutes=5)
        try:
            m.c.outbox.flush()
        except RuntimeError:
            _restart(m)                                            # the App starts again on its records
    m.c.tick()
    p = _proposal(m)
    mark = m.ledger.get_meta(f"calendar_change_unshown:{p['id']}")
    assert posted or mark                                          # never silent
    if mark and json.loads(mark)["notice"] == "failed":
        assert m.c.handovers.health()["owner_unreachable"] == 1


# -- 2. the Delayed line is never dropped ------------------------------------------------------------------------------

def test_the_delayed_line_room_is_the_longest_it_can_be():
    from harness.discord_chat import to_markdown
    room = render.units(to_markdown(render.DELAYED_ROOM))
    for day in range(7):
        for hour in range(24):
            when = (datetime(2026, 11, 30, hour, 59) + timedelta(days=day)).strftime("%a %-I:%M %p")
            assert render.units(to_markdown(render.delayed_line(when))) <= room


def test_a_card_built_right_at_the_limit_still_gets_its_delayed_line_after_a_long_restart(m):
    with m.ledger.tx() as db:
        part = m.ledger.enqueue(chat_id=1, kind="quote", text="You said: “move it”", db=db)
        body = "<b>Change your calendar?</b> " + "x" * 2000
        while not render.fits_card(body):
            body = body[:-1]                                       # measured as the runner measures, at the limit
        assert not render.fits_card(body + "x")
        card = m.ledger.enqueue(chat_id=1, kind="card", text=body, db=db)
        m.ledger.set_meta(f"outbox_after:{card}", json.dumps([part]), db)
    m.clock.t += timedelta(hours=2)                                # a long restart: past the Delayed mark
    m.c.outbox.flush()
    posted = m.link.cards[m.ledger.outbox_row(card)["message_id"]]
    assert posted["text"].startswith("*Delayed: written") or "Delayed: written" in posted["text"].split("\n")[0]
    assert render.units(posted["text"]) <= render.DISCORD_LIMIT
    assert posted["after"] == m.ledger.outbox_row(part)["message_id"]


def test_a_real_card_under_his_words_keeps_its_delayed_line_after_a_long_outage(m):
    ids = _lab(m, FRIDAYS)
    m.link.up = False
    _handed_over_late(m, LONG, _moves(FRIDAYS))
    m.clock.t += timedelta(hours=3)
    m.link.up = True
    _flush(m, 3)
    cards = _approve_cards(m)
    assert len(cards) == 1
    text = m.link.cards[cards[0]]["text"]
    assert "Delayed: written" in text.split("\n")[0] and render.units(text) <= render.DISCORD_LIMIT
    assert all("Delayed: written" in m.link.cards[c]["text"] for c in _parts(m))
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15"] * 12


# -- 3. the plain line, once, and only while it's current --------------------------------------------------------------

def _words_refused(m, link):
    link.script = lambda op, kind, text: "refuse" if kind == "alert" and "You said" in _shown(text) else None


def _lines(m):
    return [c for c in m.link.cards if "couldn't be shown with your words" in _shown(m.link.cards[c]["text"])]


@pytest.mark.parametrize("step", ["before_the_mark", "before_the_send", "after_the_link_posted"])
def test_a_crash_at_any_step_of_the_plain_line_tells_him_exactly_once(m, monkeypatch, step):
    ids = _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    _words_refused(m, link)
    if step == "before_the_mark":
        real = Outbox.tell_unshown
        crashed = []

        def tell(self):
            if not crashed:
                crashed.append(1)
                raise RuntimeError("power cut")                    # the card is dead; the mark isn't written
            return real(self)
        monkeypatch.setattr(Outbox, "tell_unshown", tell)
    else:
        words = link.script
        seen = []

        def script(op, kind, text):
            if op.startswith("unshown-") and not seen:
                seen.append(op)
                return "crash_before" if step == "before_the_send" else "crash_after"
            return words(op, kind, text)
        link.script = script
    try:
        _handed_over_late(m, LONG, _moves(FRIDAYS))
    except RuntimeError:
        _restart(m)
    for _ in range(6):
        m.clock.t += timedelta(minutes=5)
        try:
            m.c.tick()
        except RuntimeError:
            _restart(m)
    _told_and_kept(m, ids)
    pid = _proposal(m)["id"]
    assert f"unshown-{pid}" in link.calls                          # the key made from the proposal
    assert json.loads(m.ledger.get_meta(f"calendar_change_unshown:{pid}"))["notice"] == "delivered"


@pytest.mark.parametrize("how", ["replaced", "declined", "ran_out"])
def test_a_proposal_no_longer_waiting_when_its_line_would_go_gets_no_line(m, monkeypatch, how):
    _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    _words_refused(m, link)
    words = link.script
    link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else words(op, kind, text)
    _handed_over_late(m, LONG, _moves(FRIDAYS))
    _flush(m, 2)
    pid = _proposal(m)["id"]
    assert json.loads(m.ledger.get_meta(f"calendar_change_unshown:{pid}"))["notice"] == "owed"
    if how == "replaced":
        with m.ledger.tx() as db:
            assert approvals.supersede(m.ledger, pid, db=db)       # a newer card for the request races the line
    elif how == "declined":
        with m.ledger.tx() as db:
            db.execute("UPDATE proposals SET state='declined' WHERE id=?", (pid,))
    else:
        m.clock.t += timedelta(hours=13)                           # past its approval's time
    link.script = words
    _flush(m, 4)
    assert not _lines(m)
    assert json.loads(m.ledger.get_meta(f"calendar_change_unshown:{pid}"))["notice"] == "dropped"
    assert not m.c.handovers.health().get("owner_unreachable")


def test_a_replace_before_the_mark_gives_no_line_either(m, monkeypatch):
    _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    _words_refused(m, link)
    monkeypatch.setattr(Outbox, "tell_unshown", lambda self: 0)
    _handed_over_late(m, LONG, _moves(FRIDAYS))
    _flush(m, 2)
    pid = _proposal(m)["id"]
    with m.ledger.tx() as db:
        approvals.supersede(m.ledger, pid, db=db)
    monkeypatch.undo()
    Link(m, monkeypatch).script = lambda op, kind, text: None
    _flush(m, 3)
    assert not _lines(m) and m.ledger.get_meta(f"calendar_change_unshown:{pid}") is None


# -- 4. when the line itself can't go ---------------------------------------------------------------------------------

def _page(m):
    from harness.setup_web import SetupApp, render_page
    return render_page(SetupApp(m.c.vault, m.c.status_box, queue.Queue()), "u1", "Owner")


@pytest.mark.parametrize("why", ["refused", "aged_out"])
def test_the_card_and_its_line_both_failing_shows_owner_unreachable(m, monkeypatch, why):
    ids = _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    link.script = lambda op, kind, text: (
        ("refuse" if why == "refused" else "down") if op.startswith("unshown-")
        else "refuse" if "Change your calendar" in _shown(text) else None)
    _handed_over_late(m, LONG, _moves(FRIDAYS))
    _flush(m, 3)
    pid = _proposal(m)["id"]
    if why == "aged_out":
        # A line still undelivered at the outbox's age limit while its proposal still waits on him (the limit is 7
        # days and an approval lasts 12 hours, so here the limit is made an hour to reach it inside one).
        monkeypatch.setattr("harness.outbox.MAX_AGE_S", 3600)
        _flush(m, 14)
    _flush(m, 2)
    assert not _lines(m) and not _approve_cards(m)
    assert json.loads(m.ledger.get_meta(f"calendar_change_unshown:{pid}"))["notice"] == "failed"
    health = m.c.handovers.health()
    assert health["unshown"] == 1 and health["owner_unreachable"] == 1
    assert m.c.status_box["owner_unreachable"] == 1
    assert "owner_unreachable: 1" in _page(m)
    assert _proposal(m)["state"] == "proposed" and _starts(m, ids) == ["13:00"] * 12


def test_a_delivered_line_is_not_owner_unreachable(m, monkeypatch):
    _lab(m, FRIDAYS)
    link = Link(m, monkeypatch)
    _words_refused(m, link)
    _handed_over_late(m, LONG, _moves(FRIDAYS))
    _flush(m, 3)
    assert len(_lines(m)) == 1
    health = m.c.handovers.health()
    assert health["unshown"] == 1 and "owner_unreachable" not in health
    assert "owner_unreachable" not in _page(m) and "couldn't be shown with your words: 1" in _page(m)

"""0.24.7, round 2 of #117's review: resent parts read in order, room for their labels, bounded resends, the plain line
only while its proposal is still unshown, and a failed plain line never lost.

1. A part of his words sent again goes again with every part after it, in order, so his words read top to bottom and
   the card replies to the true last part. Every part of a split quote says its position ("part 2 of 4"), and a part
   sent again says "(sent again)" right after it.
2. Every part keeps room for the longest position label and the "(sent again)" mark, and the Delayed line, so a part
   split right at the limit still goes when it is sent again.
3. A part is sent again at most 3 times, with a backoff; then it is refused for good: the plain line is queued and
   the proposal marked. Every random sequence ends in a final state.
4. The plain line goes only while its proposal is still unshown, checked in the same transaction that marks it as
   being sent; a proposal that moved on drops it.
5. A plain line owed or refused for good is kept, and goes, oldest first and once each, when a send to his chat next
   works or he next writes; owner_unreachable clears for it.
All names and ids invented.
"""
import json
import random
import re
import uuid
from datetime import timedelta

import pytest

from harness import approvals, render
from harness.cain_relay import LinkError
from harness.discord_chat import to_markdown
from harness.ledger import iso
from test_cards_round2 import _shown
from test_one_card_per_ask import SUNDAYS, _approve_cards, _handed_over_late, _weekly, _moves, _starts, m  # noqa: F401
from test_cards_never_silent import LONG, _proposal, _told_and_kept, _unshown
from test_cards_never_silent_round1 import WORDS, Link, _confirmed_above, _flush, _op, _parts, _restart, _rows
from test_plain_commands import plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)


class SizedLink(Link):
    """The link, refusing (400, for good) a message over Discord's 2000 characters, as Discord does."""

    def card(self, text, rows, kind, expires=None, op=None, after=None, role=None, ordinary=None):
        if render.units(text) > render.DISCORD_LIMIT:
            self.calls.append(op)
            raise LinkError(400, "Discord refused it: too long")
        return super().card(text, rows, kind, expires=expires, op=op, after=after)


def _positions(m):
    """The position of each part of his words as posted, in posting order, and whether each says it was sent again."""
    out = []
    for c in _parts(m):
        t = _shown(m.link.cards[c]["text"])
        got = re.search(r"part (\d+) of (\d+)( \(sent again\))?:", t)
        assert got, f"a part of a split quote without its position: {t[:80]}"
        out.append((int(got.group(1)), int(got.group(2)), bool(got.group(3))))
    return out


def _mark(m, pid=None):
    raw = m.ledger.get_meta(f"calendar_change_unshown:{pid or _proposal(m)['id']}")
    return json.loads(raw) if raw else None


# -- 1. resent parts read in order -------------------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["lose_after", "lose_before"])
def test_a_middle_part_answered_unknown_ends_with_the_parts_in_order_above_the_card(m, monkeypatch, how):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    link.check = lambda after: _confirmed_above(m, after)
    m.link.up = False
    _handed_over_late(m, WORDS, _moves(SUNDAYS))
    parts = _rows(m)
    n = len(parts)
    assert n >= 3
    middle = _op(parts[1])
    link.script = lambda op, kind, text: how if op == middle else None
    m.link.up = True
    _flush(m, 4)
    got = _positions(m)
    nums = [p for p, _, _ in got]
    assert nums == sorted(nums) and nums[-1] == n                  # top to bottom, ending with the true last part
    assert all(of == n for _, of, _ in got)
    assert [p for p, _, again in got if again] == [2]              # the resent part says so after its position
    assert all(p in nums for p in range(1, n + 1))
    cards = _approve_cards(m)
    assert len(cards) == 1 and min(cards) > max(_parts(m))         # the card under all of them
    last = m.ledger.outbox_row(parts[-1]["id"])["message_id"]
    assert m.link.cards[cards[0]]["after"] == last == max(_parts(m))
    m.tap("Approve")
    assert _starts(m, ids) == ["17:25"] * 12


def _quote_and_card(m, parts, *, hold_card=False):
    """His words as parts and a card waiting on them, queued straight into the outbox."""
    with m.ledger.tx() as db:
        rows = [m.ledger.enqueue(chat_id=1, kind="quote", text=t, db=db) for t in parts]
        card = m.ledger.enqueue(chat_id=1, kind="card", text="<b>Change your calendar?</b> x", db=db,
                                buttons=[[("Approve", "a:x")]])
        m.ledger.set_meta(f"outbox_after:{card}", json.dumps(rows), db)
        if hold_card:
            db.execute("UPDATE outbox SET not_before=? WHERE id=?",
                       (iso(m.ledger.now() + timedelta(days=1)), card))
    return rows, card


def test_a_part_found_unconfirmed_after_later_parts_went_sends_it_and_every_later_part_again_in_order(m):
    rows, card = _quote_and_card(m, [f"You said, part {i} of 3: “word{i}”" for i in (1, 2, 3)],
                                 hold_card=True)
    m.c.outbox.flush()
    assert [p for p, _, _ in _positions(m)] == [1, 2, 3]
    with m.ledger.tx() as db:                                      # part 2 left with no message id
        db.execute("UPDATE outbox SET message_id=NULL WHERE id=?", (rows[1],))
        db.execute("UPDATE outbox SET not_before=? WHERE id=?", (iso(m.ledger.now()), card))
    m.c.outbox.flush()
    assert m.ledger.outbox_row(card)["state"] == "queued"          # waits for parts 2 and 3 again
    assert m.ledger.outbox_row(rows[2])["state"] == "queued"       # part 3 goes again too
    for _ in range(3):
        m.clock.t += timedelta(minutes=1)
        m.c.outbox.flush()
    assert _positions(m) == [(1, 3, False), (2, 3, False), (3, 3, False), (2, 3, True), (3, 3, True)]
    posted = m.link.cards[m.ledger.outbox_row(card)["message_id"]]
    assert posted["after"] == m.ledger.outbox_row(rows[2])["message_id"] == max(_parts(m))


def test_a_later_part_never_goes_before_an_earlier_one_is_confirmed(m, monkeypatch):
    rows, card = _quote_and_card(m, [f"You said, part {i} of 3: “word{i}”" for i in (1, 2, 3)])
    link = Link(m, monkeypatch)
    link.script = lambda op, kind, text: "down" if op == _op(m.ledger.outbox_row(rows[0])) else None
    m.c.outbox.flush()
    assert not m.link.cards                                        # part 1 is down: 2, 3 and the card wait
    assert all(m.ledger.outbox_row(r)["state"] == "queued" for r in rows + [card])
    link.script = lambda op, kind, text: None
    for _ in range(3):
        m.clock.t += timedelta(minutes=5)
        m.c.outbox.flush()
    assert [p for p, _, _ in _positions(m)] == [1, 2, 3]
    assert m.link.cards[m.ledger.outbox_row(card)["message_id"]]["after"] == max(_parts(m))


def test_a_later_part_under_a_part_refused_for_good_is_never_posted(m, monkeypatch):
    rows, card = _quote_and_card(m, [f"You said, part {i} of 3: “word{i}”" for i in (1, 2, 3)])
    link = Link(m, monkeypatch)
    link.script = lambda op, kind, text: "refuse" if op == _op(m.ledger.outbox_row(rows[1])) else None
    for _ in range(3):
        m.clock.t += timedelta(minutes=5)
        m.c.outbox.flush()
    assert [p for p, _, _ in _positions(m)] == [1]
    assert [m.ledger.outbox_row(r)["state"] for r in rows + [card]] == ["sent", "dead", "dead", "dead"]


def test_every_part_of_a_split_quote_says_its_position_and_one_message_says_none():
    assert render.quote_messages("move it") == ["You said: “move it”"]
    assert render.resent("You said: “move it”") == "You said (sent again): “move it”"
    parts = render.quote_messages(WORDS)
    assert len(parts) >= 3
    for i, p in enumerate(parts, 1):
        assert p.startswith(f"You said, part {i} of {len(parts)}: “")
        assert render.resent(p).startswith(f"You said, part {i} of {len(parts)} (sent again): “")


# -- 2. room for the labels --------------------------------------------------------------------------------------------

def _room(text):
    return render.units(to_markdown(render.DELAYED_ROOM + render.resent(text)))


@pytest.mark.parametrize("words", [
    "y" * 4500,                                                    # one long word: split at a character, to the limit
    " ".join(["abcdefghij"] * 900),
    ("@here & <b>a</b> “quote” " * 300).strip(),          # escapes and inert mentions count too
    "z" * (render.QUOTE_PART_LIMIT - 30),                          # right at the one-message limit
])
def test_every_part_keeps_room_for_its_label_the_sent_again_mark_and_the_delayed_line(words):
    parts = render.quote_messages(words)
    for p in parts:
        assert _room(p) <= render.DISCORD_LIMIT
    if len(parts) > 1:
        assert "".join(re.search("“(.*)”", p).group(1) for p in parts).replace(" ", "") \
            == render.escape(render.inert(words)).replace(" ", "")


def test_a_part_split_at_exactly_the_limit_then_resent_goes_through(m, monkeypatch):
    parts = render.quote_messages("y" * 4500)
    room = render.QUOTE_PART_LIMIT - render.units(to_markdown(render.resent(
        f"You said, part {render.QUOTE_PARTS_MAX} of {render.QUOTE_PARTS_MAX}: “”")))
    body = re.search("“(.*)”", parts[0]).group(1)
    assert len(body) == room                                       # split at exactly the limit kept for a part
    rows, card = _quote_and_card(m, parts)
    link = SizedLink(m, monkeypatch)
    first = _op(m.ledger.outbox_row(rows[0]))
    link.script = lambda op, kind, text: "lose_after" if op == first else None
    m.clock.t += timedelta(hours=2)                                # late, so the Delayed line goes on too
    for _ in range(4):
        m.clock.t += timedelta(minutes=1)
        m.c.outbox.flush()
    assert f"{first}-again1" in link.calls
    again = [c for c in _parts(m) if "(sent again)" in _shown(m.link.cards[c]["text"])]
    assert len(again) == 1
    text = m.link.cards[again[0]]["text"]
    assert "Delayed: written" in text and render.units(text) <= render.DISCORD_LIMIT
    assert all(m.ledger.outbox_row(r)["state"] == "sent" for r in rows + [card])   # never refused as too long


# -- 3. bounded resends ------------------------------------------------------------------------------------------------

def test_a_part_never_confirmed_is_sent_again_three_times_with_a_backoff_then_refused_for_good(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    m.link.up = False
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    part = _rows(m)[0]
    link.script = lambda op, kind, text: "lose_before" if op.startswith(_op(part)) else None
    m.link.up = True
    m.clock.t += timedelta(minutes=5)
    m.c.outbox.flush()
    row = m.ledger.outbox_row(part["id"])
    assert row["state"] == "queued" and row["not_before"] > iso(m.ledger.now())   # a backoff before it goes again
    m.c.outbox.flush()
    assert link.calls.count(f"{_op(part)}-again1") == 0           # not before its time
    _flush(m, 8)
    assert list(dict.fromkeys(c for c in link.calls if c and c.startswith(_op(part)))) == \
        [_op(part)] + [f"{_op(part)}-again{n}" for n in (1, 2, 3)]          # (the first also tried while down)
    assert m.ledger.outbox_row(part["id"])["state"] == "dead"
    _told_and_kept(m, ids)
    assert _mark(m)["notice"] == "delivered"


STEPS = ("ok",) * 10 + ("refuse", "down", "crash_before", "crash_after", "lose_before", "lose_after") * 2


@pytest.mark.parametrize("seed", range(40))
def test_every_random_sequence_ends_in_a_final_state(m, monkeypatch, seed):
    """Property: across random sends, refusals, unknowns and restarts, then a calm spell, every request ends final:
    the card posted with every part confirmed above it, or the plain line owed, delivered or failed (and kept)."""
    rng = random.Random(seed)
    _weekly(m, SUNDAYS)
    link = SizedLink(m, monkeypatch)
    posted = []
    link.check = lambda after: (_confirmed_above(m, after), posted.append(after))
    m.link.up = False
    _handed_over_late(m, WORDS if seed % 2 else LONG, _moves(SUNDAYS))
    m.link.up = True
    link.script = lambda op, kind, text: (lambda s: None if s == "ok" else s)(rng.choice(STEPS))
    for _ in range(60):
        m.clock.t += timedelta(minutes=5)
        try:
            m.c.outbox.flush()
        except RuntimeError:
            _restart(m)
    link.script = lambda op, kind, text: None                      # a calm spell
    for _ in range(12):
        m.clock.t += timedelta(minutes=10)
        try:
            m.c.tick()
        except RuntimeError:
            _restart(m)
    p = _proposal(m)
    mark = _mark(m, p["id"])
    card = m.ledger.db.execute("SELECT * FROM outbox WHERE kind='card' ORDER BY id DESC LIMIT 1").fetchone()
    if mark is None:
        assert card["state"] == "sent" and card["message_id"] and posted
        assert all(r["state"] == "sent" and r["message_id"] for r in _rows(m))
        assert m.link.cards[card["message_id"]]["after"] == _rows(m)[-1]["message_id"]
    else:
        assert mark["notice"] in ("owed", "delivered", "failed")
        assert p["state"] == "proposed" and card["state"] == "dead"
        line = m.ledger.outbox_row(mark["notice_row"])
        assert line is not None and (line["state"] == "sent") == (mark["notice"] == "delivered")
    for r in _rows(m):                                             # nothing left in between
        assert r["state"] in ("sent", "dead")


# -- 4. the plain line only for a proposal still unshown ---------------------------------------------------------------

def _words_refused(link):
    link.script = lambda op, kind, text: "refuse" if kind == "alert" and "You said" in _shown(text) else None


@pytest.mark.parametrize("how", ["approved", "replaced", "declined"])   # ran out: still told (#117's successor)
def test_a_line_whose_proposal_moved_on_just_before_it_goes_is_dropped(m, monkeypatch, how):
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _words_refused(link)
    words = link.script
    link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else words(op, kind, text)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 2)
    pid = _proposal(m)["id"]
    assert _mark(m, pid)["notice"] == "owed"
    with m.ledger.tx() as db:
        if how == "approved":
            db.execute("UPDATE proposals SET state='approved' WHERE id=?", (pid,))     # as Cain's tap would
            db.execute("UPDATE approvals SET consumed_at=?, outcome='approved' WHERE proposal_id=?",
                       (iso(m.ledger.now()), pid))
            m.ledger.transition(_proposal(m)["job_id"], "approved", db=db)
        elif how == "replaced":
            assert approvals.supersede(m.ledger, pid, db=db)
        elif how == "declined":
            db.execute("UPDATE proposals SET state='declined' WHERE id=?", (pid,))
    link.script = words
    before = len(link.calls)
    _flush(m, 3)
    assert not _unshown(m) and _mark(m, pid)["notice"] == "dropped"
    assert not [c for c in link.calls[before:] if c and c.startswith("unshown-")]   # never even tried


def test_the_check_and_the_in_flight_mark_are_one_transaction_so_a_replace_at_that_moment_sees_it_in_flight(
        m, monkeypatch):
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _words_refused(link)
    words = link.script
    seen = []

    def script(op, kind, text):
        if op.startswith("unshown-"):
            pid = _proposal(m)["id"]
            seen.append(_mark(m, pid)["notice"])                  # what a replace committing now reads
            with m.ledger.tx() as db:
                assert approvals.supersede(m.ledger, pid, db=db)
            return None
        return words(op, kind, text)
    link.script = script
    claims = []
    real = type(m.c.outbox)._still_current

    def still(self, pid, db=None):
        claims.append(db is not None and db.in_transaction)       # read inside the claim's own transaction
        return real(self, pid, db)
    monkeypatch.setattr(type(m.c.outbox), "_still_current", still)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 3)
    assert seen == ["sending"] and claims and all(claims)
    assert len(_unshown(m)) == 1                                   # it was in flight: it went, once


# -- 5. a failed line is not lost --------------------------------------------------------------------------------------

def _dms_refused(m, link):
    """His words refused (so the card can't go) and his DMs refused for good, so the plain line fails too."""
    link.script = lambda op, kind, text: "refuse" if (kind == "alert" and "You said" in _shown(text)) \
        or op.startswith("unshown-") or (kind == "reply" and "nudge" in text) else None


def _he_writes(m):
    with m.ledger.tx() as db:
        db.execute("INSERT INTO jobs(id, bot_id, chat_id, message_id, kind, state, text_hash, created_at, updated_at)"
                   " VALUES(?,?,?,?,?,?,?,?,?)", (str(uuid.uuid4()), m.ledger.bot_id(),
                                                  m.ledger.outbox_row(_rows(m, "card")[0]["id"])["chat_id"],
                                                  987654321 + len(m.ledger.db.execute("SELECT id FROM jobs")
                                                                  .fetchall()), "message", "answered", "h", iso(m.ledger.now()),
                                                  iso(m.ledger.now())))


@pytest.mark.parametrize("then", ["a_send_works", "he_writes", "nothing"])
def test_dms_refused_then_working_again_delivers_the_line_exactly_once(m, monkeypatch, then):
    ids = _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 3)
    pid = _proposal(m)["id"]
    assert not _unshown(m) and _mark(m, pid)["notice"] == "failed"
    assert m.c.handovers.health()["owner_unreachable"] == 1
    link.script = lambda op, kind, text: None                      # his DMs work again
    _flush(m, 3)
    assert not _unshown(m)                                         # nothing brings it back by itself
    chat = _rows(m, "card")[0]["chat_id"]
    if then == "a_send_works":
        with m.ledger.tx() as db:
            m.ledger.enqueue(chat_id=chat, kind="reply", text="Something else for you.", db=db)
    elif then == "he_writes":
        _he_writes(m)
    _flush(m, 6)
    if then == "nothing":
        assert not _unshown(m) and _mark(m, pid)["notice"] == "failed"
        return
    _told_and_kept(m, ids)                                         # exactly once
    assert _mark(m, pid)["notice"] == "delivered"
    assert f"unshown-{pid}-again1" in link.ops
    assert "owner_unreachable" not in m.c.handovers.health() and not m.c.status_box.get("owner_unreachable")
    with m.ledger.tx() as db:                                      # more sends and messages never bring it twice
        m.ledger.enqueue(chat_id=chat, kind="reply", text="And another.", db=db)
    _he_writes(m)
    _flush(m, 4)
    assert len(_unshown(m)) == 1


def test_an_owed_line_waiting_out_a_backoff_goes_as_soon_as_a_send_to_him_works(m, monkeypatch):
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _words_refused(link)
    words = link.script
    link.script = lambda op, kind, text: "down" if op.startswith("unshown-") else words(op, kind, text)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    for _ in range(8):                                             # the backoff grows past the next flush
        m.clock.t += timedelta(seconds=30)
        m.c.outbox.flush()
    pid = _proposal(m)["id"]
    line = m.ledger.outbox_row(_mark(m, pid)["notice_row"])
    assert _mark(m, pid)["notice"] == "owed" and line["not_before"] > iso(m.ledger.now() + timedelta(seconds=30))
    link.script = words
    m.clock.t += timedelta(seconds=1)
    with m.ledger.tx() as db:
        m.ledger.enqueue(chat_id=line["chat_id"], kind="reply", text="Something else for you.", db=db)
    m.c.outbox.flush()
    assert len(_unshown(m)) == 1 and _mark(m, pid)["notice"] == "delivered"


def _twin(m, pid):
    """A second request kept unshown like the first, its plain line failed later: its proposal, approval, change line
    and dead line copied under new ids."""
    new, nonce = str(uuid.uuid4()), str(uuid.uuid4())
    mark = _mark(m, pid)
    old = m.ledger.outbox_row(mark["notice_row"])
    with m.ledger.tx() as db:
        db.execute("INSERT INTO proposals SELECT ?, job_id, effect_type, params_json, params_hash, policy_version,"
                   " state, created_at, expires_at FROM proposals WHERE id=?", (new, pid))
        db.execute("INSERT INTO approvals(nonce, proposal_id, owner_user_id, chat_id, message_id, params_hash,"
                   " policy_version, created_at, expires_at) SELECT ?, ?, owner_user_id, chat_id, NULL, params_hash,"
                   " policy_version, created_at, expires_at FROM approvals WHERE proposal_id=?", (nonce, new, pid))
        m.ledger.set_meta(f"calendar_change_summary:{new}",
                          m.ledger.get_meta(f"calendar_change_summary:{pid}"), db)
        nid = m.ledger.enqueue(chat_id=old["chat_id"], kind="reply", text=old["text"], job_id=old["job_id"], db=db)
        db.execute("UPDATE outbox SET state='dead' WHERE id=?", (nid,))
        m.ledger.set_meta(f"outbox_notice:{nid}", new, db)
        m.ledger.set_meta(f"outbox_op:{nid}", f"unshown-{new}", db)
        m.ledger.set_meta(f"calendar_change_unshown:{new}", json.dumps(
            dict(mark, notice="failed", notice_row=nid, since=iso(m.ledger.now()))), db)
    return new


def test_several_failed_lines_go_oldest_first_each_once(m, monkeypatch):
    _weekly(m, SUNDAYS)
    link = Link(m, monkeypatch)
    _dms_refused(m, link)
    _handed_over_late(m, LONG, _moves(SUNDAYS))
    _flush(m, 3)
    first = _proposal(m)["id"]
    assert _mark(m, first)["notice"] == "failed"
    m.clock.t += timedelta(minutes=1)
    second = _twin(m, first)
    m.c.tick()
    assert m.c.handovers.health()["owner_unreachable"] == 2
    link.script = lambda op, kind, text: None
    m.clock.t += timedelta(minutes=1)
    _he_writes(m)
    _flush(m, 4)
    lines = [c for c in link.calls if c and c.startswith("unshown-") and c in link.ops]
    assert lines == [f"unshown-{first}-again1", f"unshown-{second}-again1"]
    assert len(_unshown(m)) == 2
    assert _mark(m, first)["notice"] == _mark(m, second)["notice"] == "delivered"
    assert "owner_unreachable" not in m.c.handovers.health()

"""Harness 0.27.1 (Cain 0.27.5, round 1 of review): each card says what it is, read from what its buttons do, never
from their words, and Cain's link keeps it per message for Needs you on his site (feed/core.ts asksChoice).

- Every button label the specialist can put on a card is read from its own builders (card_labels.py walks their
  syntax), each with the choice kind or approval behind it, and none is left unread.
- The link's fallback for a record with no role (RECEIPT_ONLY_LABELS, RECEIPT_ONLY_PATTERNS, TOGGLE_LABELS in
  feed/core.ts) names only labels proven here to sit on a receipt's Undo alone, or the toggle row: a NO_CHOICE label
  reused on a real question fails, and so does a new "Stored:" option anywhere but the school-runs card's used-up
  button.
- card_role reads the kind from the ledger: approval, question, receipt, answered or notice; the outbox sends it with
  every card and every edit of a card's buttons, and LinkChat hands it on to the link.
All names invented.
"""
import json
import pathlib
import re

import pytest

from harness import choices
from harness.cain_relay import CainLink
from harness.discord_chat import LinkChat
from harness.outbox import Outbox
from conftest import OWNER
from fakes import FakeBot
import card_labels

ROOT = pathlib.Path(__file__).resolve().parents[1]
FEED = (ROOT / "cain/rootfs/opt/cain/feed/core.ts").read_text()
LINK = (ROOT / "cain/rootfs/opt/cain/link/core.ts").read_text()


def _ts_strings(name: str) -> list[str]:
    body = re.search(r"export const " + name + r": readonly string\[\] = \[(.*?)\];", FEED, re.S).group(1)
    return re.findall(r'"([^"]*)"', body)


def _ts_patterns() -> list[re.Pattern]:
    body = re.search(r"export const RECEIPT_ONLY_PATTERNS: readonly RegExp\[\] = \[(.*?)\];", FEED, re.S).group(1)
    return [re.compile(p) for p in re.findall(r"/((?:[^/\\]|\\.)+)/", body)]


def _sample(pattern: str) -> str:
    """One label an f-string label can make: each placeholder a count."""
    return re.sub(r"\\(.)", r"\1", pattern.replace(".+", "3"))


@pytest.fixture(scope="module")
def buttons():
    return card_labels.Walk().buttons()


def _texts(labels) -> list[str]:
    """A button's possible labels as text, folded as the link folds them; a pattern by its sample."""
    out = []
    for v in labels:
        if isinstance(v, str):
            out.append(v.strip().lower())
        elif isinstance(v, tuple) and v[0] == "pattern":
            out.append(_sample(v[1]).strip().lower())
    return out


def test_every_label_and_kind_the_specialist_can_emit_is_read_from_its_builders(buttons):
    assert len(buttons) > 30
    unread = [b["where"] for b in buttons if card_labels.UNKNOWN in b["labels"] or card_labels.UNKNOWN in b["kinds"]]
    assert unread == [], f"button labels or kinds the walk can't read: {unread}"
    kinds = set().union(*(b["kinds"] for b in buttons))
    assert kinds - {"approval"} <= choices.KINDS
    assert choices.RECEIPT_KINDS <= choices.KINDS
    # The builders do put Undo on each receipt kind they mint (all but meaning_undo, which nothing mints).
    assert {k for k in kinds if k in choices.RECEIPT_KINDS} == choices.RECEIPT_KINDS - {"meaning_undo"}
    assert set(card_labels.toggle_labels()) == {"Stop", "Turn back on"}


def test_the_links_fallback_labels_sit_on_a_receipt_alone(buttons):
    on_receipt, elsewhere = set(), set()
    for b in buttons:
        (on_receipt if b["kinds"] <= choices.RECEIPT_KINDS else elsewhere).update(_texts(b["labels"]))
        assert not (b["kinds"] & choices.RECEIPT_KINDS and b["kinds"] - choices.RECEIPT_KINDS), b["where"]
    proven = on_receipt - elsewhere
    toggles = {t.lower() for t in card_labels.toggle_labels()}
    assert set(_ts_strings("TOGGLE_LABELS")) == toggles
    fallback = set(_ts_strings("RECEIPT_ONLY_LABELS"))
    # Every label the link drops on is one the specialist puts on a receipt's Undo, and on nothing else.
    assert fallback <= proven, f"not proven receipt-only: {sorted(fallback - proven)}"
    assert not toggles & (on_receipt | elsewhere), "a builder reuses the toggle row's words"
    patterns = _ts_patterns()
    assert patterns
    for p in patterns:
        assert any(p.fullmatch(t) for t in on_receipt), f"{p.pattern} matches no receipt label"
        assert not [t for t in elsewhere if p.fullmatch(t)], f"{p.pattern} matches a label that asks a choice"
    # And every Undo label of a receipt is on the link's list, so a receipt from before roles still drops out.
    assert all(t in fallback or any(p.fullmatch(t) for p in patterns) for t in on_receipt)


def test_stored_is_only_the_school_runs_cards_used_up_button(buttons):
    stored = [b for b in buttons for t in _texts(b["labels"]) if t.startswith("stored")]
    assert stored == [], f"a label that starts with Stored: {[b['where'] for b in stored]}"
    calls = [(b["where"], v[1]) for b in buttons for v in b["labels"] if isinstance(v, tuple) and v[0] == "call"]
    assert [c for _, c in calls] == ["_label"] and calls[0][0].startswith("school_rule.py:")
    src = (ROOT / "harness/app/harness/school_rule.py").read_text()
    show = src[src.index("def _show("):src.index("def retire(")]
    assert "consumed_at=?" in show                 # minted used up: card_role reads it as answered
    # The link and the feed take no "Stored:" prefix as a stored choice.
    assert "Stored" not in FEED[FEED.index("export const TOGGLE_LABELS"):FEED.index("const SNOWFLAKE")]


def test_both_sides_name_the_same_roles():
    body = re.search(r"export const CARD_ROLES = \[(.*?)\] as const;", LINK, re.S).group(1)
    assert tuple(re.findall(r'"([^"]*)"', body)) == choices.ROLES


def _mint(ledger, kind, *, used=False):
    with ledger.tx() as db:
        n = choices.mint(ledger, kind=kind, target="T1", chat_id=OWNER, ttl_s=600, db=db)
        if used:
            db.execute("UPDATE choices SET consumed_at=? WHERE nonce=?", ("2026-01-01T00:00:00+00:00", n))
    return choices.callback_data(n)


def test_card_role_reads_what_the_buttons_do(ledger):
    db = ledger.db
    undo = _mint(ledger, "calendar_change_undo")
    which = _mint(ledger, "calendar_change_which")
    stored = _mint(ledger, "school_runs_rule", used=True)
    assert choices.card_role(db, None) == "notice"
    assert choices.card_role(db, [[("Undo", undo)]]) == "receipt"
    assert choices.card_role(db, [[("Undo", which), ("Undo", _mint(ledger, "calendar_change_which"))]]) == "question"
    assert choices.card_role(db, [[("Undo", undo), ("Try again", _mint(ledger, "calendar_change_try_again"))]]) == "question"
    assert choices.card_role(db, [[("Approve", "a:x"), ("Decline", "d:x")]]) == "approval"
    assert choices.card_role(db, [[("Stored: None", stored)]]) == "answered"
    assert choices.card_role(db, [[("Stored: None", _mint(ledger, "school_runs_rule"))]]) == "question"
    assert choices.card_role(db, [[("Undo", "c:nosuchnonce")]]) == "question"   # one it can't place counts


def test_the_outbox_sends_each_card_and_each_edit_with_its_role(ledger):
    bot = FakeBot()
    undo = _mint(ledger, "drive_undo")
    which = _mint(ledger, "calendar_change_which")
    with ledger.tx() as db:
        ledger.enqueue(chat_id=OWNER, kind="card", text="Moved Swim to 4:30.", buttons=[[["Undo", undo]]], db=db)
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.flush()
    assert bot.roles == ["receipt"]
    mid = bot.sent[-1][3]
    with ledger.tx() as db:      # the same card, edited in place to ask which
        ledger.enqueue(chat_id=OWNER, kind="rebutton", text=str(mid), buttons=[[["Card 1", which], ["Neither", which]]], db=db)
        ledger.enqueue(chat_id=OWNER, kind="unbutton", text=str(mid), db=db)
    ob.flush()
    assert bot.edit_roles == ["question", "notice"]


def test_linkchat_hands_the_role_to_the_link():
    seen = []

    class Link(CainLink):
        def __init__(self):
            pass

        def _call(self, method, path, body=None, **kw):
            seen.append((path, body))
            return {"id": 7} if path == "/card" else {}
    chat = LinkChat(Link())
    chat.send_message(OWNER, "Moved Swim.", [[("Undo", "c:abc")]], kind="card", role="receipt")
    chat.edit_reply_markup(OWNER, 7, [[("Card 1", "c:def")]], role="question")
    chat.edit_reply_markup(OWNER, 7, None)
    assert seen[0][0] == "/card" and seen[0][1]["role"] == "receipt"
    assert seen[1] == ("/buttons", {"card": 7, "rows": seen[1][1]["rows"], "role": "question"})
    assert "role" not in seen[2][1]
    json.dumps(seen)

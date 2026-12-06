"""Choices: taps that change no part of the world.

Undoing a rule, picking a side in a rule conflict, confirming a settings
change made on the add-on page: none of these is an effect, but each is
still a decision only he may make. They get the same binding an approval
gets -- his account, his private chat, the exact message the buttons were
sent on, unexpired, single use -- in their own table and with their own
callback prefix, so a choice can never be confused with an approval.

One tap per card: consuming any button on a message consumes all of its
siblings, so "keep new" and "keep old" cannot both happen.

The family_add_* kinds carry the same binding. One of them does reach the
world: family_add_undo deletes the one event its target names, under
family_add.py's checks, and only after the tap is consumed.
"""
from __future__ import annotations

import json
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta

from .ledger import Ledger, iso

KINDS = frozenset({"rule_undo", "rule_keep_new", "rule_keep_old",
                   "settings_approve", "settings_decline", "family_add_enable",
                   "family_add_undo", "family_add_loosen", "family_add_keep",
                   "rule_approve", "rule_decline", "calendar_change_undo",
                   "mail_dates_undo", "mail_dates_family", "mail_dates_gmail",
                   "mail_dates_skip", "cain_question", "meaning_answer", "meaning_undo",
                   "place_skip", "stopped_redo", "stopped_drop", "drive_undo", "drive_skip",
                   "drive_remove", "drive_keep", "calendar_change_add_anyway",
                   "calendar_change_propose_again", "calendar_change_which",
                   "calendar_change_fast_on", "calendar_change_fast_keep", "calendar_change_fast_off",
                   "calendar_change_smoke_clear", "calendar_change_try_again", "calendar_change_restart",
                   "calendar_change_gate_open", "calendar_change_conform_again",
                   "calendar_change_step_start", "migration_check", "migration_override",
                   "migration_restore", "migration_clock", "tap_reconfirm", "school_runs_rule"})
PREFIX = "c"
# Harness 0.27.1 (Cain 0.27.5): the kinds whose button only takes back something already done, a receipt's Undo.
# card_role reads a card's kind from these, never from its words; tests/test_card_role.py proves from the builders
# that every label on one of these is an Undo of a receipt, and that Cain's link falls back on no other label.
RECEIPT_KINDS = frozenset({"calendar_change_undo", "rule_undo", "drive_undo", "family_add_undo", "mail_dates_undo",
                           "meaning_undo"})
# What a card is, as Cain's link keeps it per message for the Needs you list on his site (feed/core.ts asksChoice):
# approval (an Approve or Decline of a change), question (any other choice still open), receipt (only Undo buttons),
# answered (only a used-up button showing the choice he stored, the school-runs card) and notice (no buttons of its
# own; the Stop row alone).
ROLES = ("approval", "question", "receipt", "answered", "notice")
STORED = "Stored: "


def _shows_saved(db, kind, target, label: str) -> bool:
    """Harness 0.27.2 (follow-ups to round 2 of review): the school-runs card's used-up button made from his saved
    choice (school_rule._show), and nothing else: its kind is the school-runs rule's, its target names the choice it
    shows, that choice is the rule stored now, and its label is the one _show makes for it. Any other consumed choice
    carrying "shown" and a "Stored: " label is not a stored choice, and its card still asks."""
    from . import school_rule                 # here, not at the top: school_rule imports this module
    if kind != school_rule.KIND:
        return False
    try:
        got = json.loads(target or "")
    except ValueError:
        return False
    shown = got.get("shown") if isinstance(got, dict) else None
    if not isinstance(shown, str) or not school_rule.valid(shown):
        return False
    row = db.execute("SELECT value FROM meta WHERE key=?", (school_rule.RULE,)).fetchone()
    return row is not None and row["value"] == shown and label == school_rule._label(shown)


def card_role(db, buttons, *, edit: bool = False) -> str:
    """What a card is, from the buttons it is posted or edited with ([[(label, data), ...], ...], data before the
    link's "k:"), read from what each button does: its approval, or the kind and state of its choice in the ledger.
    A button the ledger can't place counts as a question, so a card is never taken for a receipt by mistake.

    Round 2 of review: answered only on the edit (`edit`) that installs the used-up "Stored: ..." button minted from
    the saved choice; a fresh post or a retry whose nonce was used up is still a question. 0.27.2: and only the
    school-runs card's, from the choice stored now (_shows_saved)."""
    pairs = [(str(b[0]), str(b[1])) for row in (buttons or []) for b in row if len(b) > 1]
    if not pairs:
        return "notice"
    seen = set()
    for label, data in pairs:
        nonce = parse(data)
        if nonce is None:
            prefix = data.split(":", 1)[0]
            seen.add("approval" if prefix in ("a", "d") else "question")
            continue
        row = db.execute("SELECT kind, target, consumed_at FROM choices WHERE nonce=?", (nonce,)).fetchone()
        if row is None:
            seen.add("question")
        elif row["kind"] in RECEIPT_KINDS:
            seen.add("receipt")
        elif edit and row["consumed_at"] and label.startswith(STORED) and _shows_saved(db, row["kind"], row["target"], label):
            seen.add("answered")
        else:
            seen.add("question")
    for role in ("approval", "question", "receipt", "answered"):
        if role in seen:
            return role
    return "question"


@dataclass(frozen=True)
class ChoiceVerdict:
    ok: bool
    reason: str
    kind: str | None = None
    target: str | None = None


def callback_data(nonce: str) -> str:
    data = f"{PREFIX}:{nonce}"
    if len(data.encode("utf-8")) > 64:
        raise ValueError("callback_data over 64 bytes")
    return data


def parse(data: str | None) -> str | None:
    if not data or not data.startswith(PREFIX + ":"):
        return None
    nonce = data[len(PREFIX) + 1:]
    if not nonce or len(nonce) > 48:
        return None
    return nonce


def mint(ledger: Ledger, *, kind: str, target: str, chat_id: int, ttl_s: int,
         db=None) -> str:
    if kind not in KINDS:
        raise ValueError(f"unknown choice kind {kind!r}")
    nonce = secrets.token_urlsafe(18)
    now = ledger.now()
    (db or ledger.db).execute(
        "INSERT INTO choices(nonce, kind, target, chat_id, message_id, created_at,"
        " expires_at) VALUES(?,?,?,?,?,?,?)",
        (nonce, kind, target, chat_id, None, iso(now), iso(now + timedelta(seconds=ttl_s))))
    return nonce


def bind(ledger: Ledger, nonce: str, message_id: int) -> None:
    if not isinstance(message_id, int) or message_id <= 0:
        raise ValueError("not a real message id")
    with ledger.tx() as db:
        cur = db.execute("UPDATE choices SET message_id=? WHERE nonce=? AND message_id IS NULL",
                         (message_id, nonce))
        if cur.rowcount != 1:
            raise ValueError("choice already bound or missing")


def kind_of(ledger: Ledger, nonce: str) -> str | None:
    """Looks, consumes nothing: for a card that must stay usable."""
    row = ledger.db.execute("SELECT kind FROM choices WHERE nonce=?", (nonce,)).fetchone()
    return row["kind"] if row else None


def verify_and_consume(ledger: Ledger, inc, *, owner_user_id: int) -> ChoiceVerdict:
    nonce = parse(inc.callback_data)
    if nonce is None:
        return ChoiceVerdict(False, "unrecognized callback")
    if inc.user_id != owner_user_id or inc.chat_id != owner_user_id \
            or inc.chat_type != "private":
        return ChoiceVerdict(False, "not his tap")
    now = ledger.now()
    with ledger.tx() as db:
        c = db.execute("SELECT * FROM choices WHERE nonce=?", (nonce,)).fetchone()
        if c is None:
            return ChoiceVerdict(False, "unknown choice")
        if c["consumed_at"] is not None:
            return ChoiceVerdict(False, "already used")
        if c["message_id"] is None or c["message_id"] != inc.message_id \
                or c["chat_id"] != inc.chat_id:
            return ChoiceVerdict(False, "tap is not on the card it belongs to")
        if datetime.fromisoformat(c["expires_at"]) <= now:
            return ChoiceVerdict(False, "expired")
        cur = db.execute(
            "UPDATE choices SET consumed_at=?, consumed_update_id=?"
            " WHERE chat_id=? AND message_id=? AND consumed_at IS NULL",
            (iso(now), inc.update_id, c["chat_id"], c["message_id"]))
        if cur.rowcount < 1:
            return ChoiceVerdict(False, "already used")
        ledger.event("choice", {"kind": c["kind"], "target": c["target"],
                                "update": inc.update_id}, db=db)
    return ChoiceVerdict(True, c["kind"], c["kind"], c["target"])

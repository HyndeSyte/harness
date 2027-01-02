"""Button taps. Two kinds, two prefixes, two tables -- never confused.

  a:/d:<nonce>  approve or decline a proposed effect (approvals.py)
  c:<nonce>     a choice (choices.py); only a Family calendar Undo reaches the world

Every tap is answered (his client shows a spinner until it is). A tap
that fails a binding check gets a short reason and changes nothing. A tap
that counts gets a message saying what happened, and its buttons are
removed so the card can't be tapped again.
"""
from __future__ import annotations

import logging
from typing import Callable

from . import approvals, choices, commands, render, rules, school_rule
from .mail_dates import KeepCard
from .scrub import scrub_owner as owner_scrubbed   # twenty-seventh round: his own words, known secrets only
from .chat import ChatError
from .ledger import Ledger

log = logging.getLogger("harness.callbacks")

REFUSALS = {
    "already used": "Already done.",
    "expired": "That offer expired.",
    "tap is not on the card it belongs to": "That button isn't valid here.",
    "unknown approval": "That button isn't valid any more.",
    "unknown choice": "That button isn't valid any more.",
    "proposal is no longer open": "That's no longer open.",
    "replaced": "Replaced by a newer card.",
    "replaced_by_update": "Replaced when Harness updated. Nothing was done.",
    "confirm_after_note": "A newer note came in after this card and doesn't change it. Approve once more to go ahead as shown.",
    "expired_after_note": "This card ran out after the newer note, before your second Approve, so nothing was done.",
    "replaced_after_note": "A newer card replaced this one after the note, before your second Approve, so nothing was done.",
    "proposal changed after the card was shown": "That changed after you saw it; not done.",
    "policy changed since the card was shown": "The rules changed since; not done.",
}


class Callbacks:
    def __init__(self, ledger: Ledger, api, *, owner_user_id: int, policy_version: str,
                 settings_fn: Callable[[str, str], str] | None = None, family_add=None,
                 calendar_change=None, mail_dates=None, meaning_live=None):
        self.meaning_live = meaning_live         # meaning_live.MeaningLive, or None
        self.calendar_change = calendar_change   # calendar_change.CalendarChange, or None
        self.mail_dates = mail_dates             # mail_dates.MailDates, or None
        self.ledger = ledger
        self.api = api
        self.owner = owner_user_id
        self.policy_version = policy_version
        self.settings_fn = settings_fn     # (change_id, "approve"|"decline") -> message
        self.family_add = family_add       # family_add.FamilyAdd, or None
        self.invite_test = None                  # its on_choice(target) -> message (invite_test.py)
        self.migration_fn: Callable[[str, str], str] | None = None   # (kind, target) -> message (eleventh round)
        # Cain 0.28.0: what a tap from his site would have been told to him alone; the link puts it on the site's
        # answers list instead of his DM (Controller._press_inner reads it after each press).
        self.site_said = ""
        self.reconfirm_fn: Callable[[str], str] | None = None   # a tap relisted after a restore (fifteenth round)

    def handle(self, inc) -> str:
        """Returns what happened, for tests and the event log."""
        nonce = choices.parse(inc.callback_data)
        if nonce is not None and self.family_add is not None \
                and choices.kind_of(self.ledger, nonce) == "family_add_loosen" \
                and self.family_add.stopped():
            # Nothing is consumed, so this same card still works after /resume.
            self._answer(inc, "Stopped. Nothing changed.")
            with self.ledger.tx() as db:
                self.ledger.enqueue(chat_id=inc.chat_id, kind="reply", db=db, text=(
                    "I'm stopped, so nothing changed and I didn't read the calendar. That card "
                    "still works after you turn me back on."))
            return "stopped"
        if nonce is not None:
            v = choices.verify_and_consume(self.ledger, inc, owner_user_id=self.owner,
                                           taking=getattr(self.calendar_change, "undo_chosen", None))
            if not v.ok:
                self._answer(inc, REFUSALS.get(v.reason, "Not valid."))
                return v.reason
            message = v.said or self._apply_choice(v.kind, v.target)
            # 0.28.10: a mail card whose Apply couldn't be checked stays live with its buttons.
            kept = isinstance(message, KeepCard) and self.mail_dates is not None \
                and self.mail_dates.keep_card(v.target, inc.chat_id, inc.message_id, inc.update_id)
        else:
            kept = False
            v = approvals.verify_and_consume(self.ledger, inc, owner_user_id=self.owner,
                                             policy_version=self.policy_version)
            if not v.ok:
                self._answer(inc, REFUSALS.get(v.reason, "Not valid."))
                return v.reason
            # His tap's reply says what will happen; the receipt says what did, once it's read back.
            said = (self.calendar_change.tap_words(v.proposal_id)
                    if v.action == "approve" and self.calendar_change is not None else None)
            left = None
            if v.action == "decline" and self.calendar_change is not None:
                with self.ledger.tx() as db:
                    left = self.calendar_change.decline_words(v.proposal_id, db)
            message = (said or "Approved. It will run now." if v.action == "approve"
                       else left or "Declined. Nothing was done.")
        self._answer(inc, None)
        if not kept:
            self._strip_buttons(inc)
        with self.ledger.tx() as db:
            if message:                    # a rule's own card has already said it
                self.ledger.enqueue(chat_id=inc.chat_id, kind="reply", text=render.fit(message),
                                    db=db)
            self.ledger.release_held(db=db)
        return "ok"

    def _apply_choice(self, kind: str, target: str) -> str:
        try:
            if kind == "rule_approve":
                return self._keep_rule(target)
            if kind == "rule_decline":
                return render.escape(rules.decline(self.ledger, target))
            if kind == "rule_undo":
                return render.escape(rules.undo(self.ledger, target)) + \
                    f" <i>({render.escape(target)} retired)</i>"
            if kind == "rule_keep_new":
                return render.escape(rules.resolve(self.ledger, target, "new"))
            if kind == "rule_keep_old":
                return render.escape(rules.resolve(self.ledger, target, "old"))
        except rules.RuleError as e:
            return render.escape(f"Nothing changed: {owner_scrubbed(e)}.")
        if kind in ("settings_approve", "settings_decline") and self.settings_fn:
            return render.escape(self.settings_fn(
                target, "approve" if kind == "settings_approve" else "decline"))
        if kind in ("migration_check", "migration_override", "migration_restore", "migration_clock") \
                and self.migration_fn is not None:
            return self.migration_fn(kind, target)            # the ledger's own migration (eleventh round)
        if kind == "invite_test" and self.invite_test is not None:
            return self.invite_test.on_choice(target)
        if kind == "school_runs_rule":
            return school_rule.on_choice(self.ledger, target)   # 0.26.0: his standing rule, a fixed template
        if kind == "tap_reconfirm" and self.reconfirm_fn is not None:
            return self.reconfirm_fn(target)                  # the tap he made before the restore, taken now
        if kind.startswith("family_add_") and self.family_add is not None:
            return self.family_add.on_choice(kind, target)   # plain text, no model words
        if kind.startswith("calendar_change_") and self.calendar_change is not None:
            return self.calendar_change.on_choice(kind, target)
        if kind.startswith("mail_dates_") and self.mail_dates is not None:
            return self.mail_dates.on_choice(kind, target)
        if kind in ("stopped_redo", "stopped_drop"):   # what he asked while stopped
            return commands.on_stopped_choice(self.ledger, kind, target, undo=self._undo_kept)
        if kind in ("meaning_answer", "meaning_undo", "place_skip", "drive_undo", "drive_skip",
                    "drive_remove", "drive_keep") \
                and self.meaning_live is not None:
            return self.meaning_live.on_choice(kind, target)   # templates only, no model words
        return "Nothing changed."

    def _undo_kept(self, which: str, target: str) -> str:
        """An Undo he tapped while stopped, at his Do it now: commands has already asked for it, with
        the card's answer, and its own module carries it out, reading each event first."""
        if which == "calendar_change" and self.calendar_change is not None:
            return "Undoing it now."
        if which == "family_add" and self.family_add is not None:
            return self.family_add.undo_asked(target)
        return "Nothing changed."

    def _keep_rule(self, target: str) -> str:
        """His tap on a rule's card. It now behaves as a correction always has: an
        Undo button, or a question if it clashes."""
        with self.ledger.tx() as db:
            out = rules.confirm(self.ledger, target, db=db)
            if out.status == "quarantined":
                old = out.conflicts_with[0]
                new_n = choices.mint(self.ledger, kind="rule_keep_new", target=out.rule_id,
                                     chat_id=self.owner, ttl_s=rules.CARD_TTL_S, db=db)
                old_n = choices.mint(self.ledger, kind="rule_keep_old", target=out.rule_id,
                                     chat_id=self.owner, ttl_s=rules.CARD_TTL_S, db=db)
                self.ledger.enqueue(
                    chat_id=self.owner, kind="reply", db=db,
                    text=(f"That clashes with rule {render.escape(old)}. "
                          f"Use the new one ({render.escape(out.rule_id)}) or keep the old?"),
                    buttons=[[("Use new", choices.callback_data(new_n)),
                              ("Keep old", choices.callback_data(old_n))]],
                    binds=[{"type": "choice", "nonce": new_n}, {"type": "choice", "nonce": old_n}])
                return ""
            undo_n = choices.mint(self.ledger, kind="rule_undo", target=out.rule_id,
                                  chat_id=self.owner, ttl_s=rules.CARD_TTL_S, db=db)
            self.ledger.enqueue(
                chat_id=self.owner, kind="reply", db=db,
                text=render.fit(render.family_text(out.message)
                                + f" <i>({render.escape(out.rule_id)})</i>"),
                buttons=[[("Undo", choices.callback_data(undo_n))]],
                binds=[{"type": "choice", "nonce": undo_n}])
        return ""

    def _answer(self, inc, text: str | None) -> None:
        if str(inc.callback_id).startswith("site:"):
            # An answer from his site has no interaction to answer. Fix-only round 3: within one press a later call
            # with no words keeps the reason an earlier call gave (the controller clears it at the start of each
            # press, so nothing carries over from one press to the next); a later call with words says its own.
            if text:
                self.site_said = text
            return
        try:
            self.api.answer_callback(inc.callback_id, text)
        except ChatError as e:
            log.info("answering the tap failed: %s", e)

    def _strip_buttons(self, inc) -> None:
        try:
            self.api.edit_reply_markup(inc.chat_id, inc.message_id, None)
        except ChatError as e:
            log.info("removing buttons failed: %s", e)

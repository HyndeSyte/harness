"""A calendar change he typed on his site: his signed tap on the exact change is what does it (site_taps.py).

Typed words prove nothing: the change Cain hands over for them always waits on a card (runner, the "site" flag). The
card goes to the link with its id and the strings his page shows; his device signs the id, his answer and a digest of
the strings. This kind finds the open card by that id and takes the tap as a tap in Discord is taken, once. The card
in Discord stays and closes when either is used. A fresh card (the event changed) has a new id.
"""
from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime

from . import approvals, effects, handover, render
from .site_taps import Offer, Tap, Word

KIND = "change"
ANSWERS = {"do": "approve", "not": "decline"}
SEEN = "site_change_signed"                  # meta: when the first signed tap on a change was taken
LINE = "you tapped Do it on your site for the change on the card above."
GONE = "That tap wasn't taken: that card isn't open any more. A newer card under your message is the one to tap."
NOT_DONE = "That tap didn't go through and nothing changed. The card is still open."
HELD = "Not taken: that card is being answered from his site right now. Nothing more was done."
UNSIGNED = ("Not taken: on his site this card is answered with Do it or Not now under his message, which his device "
            "signs. This came from an older page; a reload brings the new one. The card in Discord works as ever.")


def typed_on_site(ledger, job_id: str) -> bool:
    """Whether a request, or the message it is a part of, was typed on his site."""
    try:
        return any("site" in json.loads(ledger.get_meta(f"job_flags:{j}") or "[]")
                   for j in {job_id, ledger.get_meta(f"job_parent:{job_id}") or job_id})
    except ValueError:
        return True                              # unreadable: the careful way


def _open(db, nonce: str, now: datetime):
    """A calendar change's approval with its proposal, or None."""
    a = db.execute("SELECT a.nonce, a.message_id, a.expires_at, a.consumed_at, a.consumed_update_id, a.outcome, "
                   "p.id, p.params_json, p.state, p.effect_type, p.job_id FROM approvals a JOIN proposals p ON p.id=a.proposal_id "
                   "WHERE a.nonce=?", (nonce,)).fetchone()
    if a is None or a["effect_type"] != effects.CALENDAR_CHANGE:
        return None
    return a


def _live(a, now: datetime) -> bool:
    return a is not None and a["consumed_at"] is None and a["message_id"] is not None and a["state"] == "proposed" \
        and datetime.fromisoformat(a["expires_at"]) > now


def _clock(text) -> str:
    return str(text)[:16].replace("T", " ")


def _exact(ledger, a) -> list[str]:
    """All the write rests on, with dates as dates: each change's fields, and each event it was bound to."""
    out = []
    for c in json.loads(a["params_json"]).get("changes") or []:
        parts = [f'{c.get("op")} "{c.get("title")}" on {str(c.get("calendar")).capitalize()}']
        parts += [f"{name} {_clock(c[k]) if k in ('start', 'end') else c[k]}" for k, name in (
            ("dates", "on"), ("start", "starts"), ("end", "ends"), ("days", "days"), ("until", "until"),
            ("location", "at")) if c.get(k)]
        out.append("Exactly: " + "; ".join(parts))
    try:
        bound = (json.loads(ledger.get_meta(f"calendar_change_bound:{a['id']}") or "{}").get("bound")) or []
    except ValueError:
        bound = []
    out += [f'The event as it is now: "{b.get("title")}", {_clock(b.get("start"))}, '
            f'{str(b.get("calendar")).capitalize()}' for b in bound]
    return out


def offer(ledger, text: str, buttons) -> dict | None:
    """For a card as it goes out: what his site shows for it, or None when it is no card of a change typed there: the
    card's lines as sent, all the write rests on (_exact), and the answers as worded. Kept, for the tap's check."""
    for row in buttons or []:
        for b in row:
            got = approvals.parse_callback_data(str(b[1])) if len(b) > 1 else None
            if got is None or got[0] != "approve":
                continue
            a = _open(ledger.db, got[1], ledger.now())
            if a is None or not typed_on_site(ledger, a["job_id"]):
                return None
            strings = [line.strip() for line in render.plain(text).splitlines() if line.strip()] + _exact(ledger, a) \
                + ["Answers: " + " / ".join(str(x[0]) for x in row)]
            ledger.set_meta(f"site_change:{got[1]}", json.dumps(strings))
            return {"kind": KIND, "id": got[1], "strings": strings, "answers": sorted(ANSWERS)}
    return None


def refusal(ledger, press: dict) -> str:
    """Why a press on a card can't be taken, or "". `signed`: only this file's own press for a tap it claimed (the
    link sends strings under fixed names, handover.py). A signed tap holds the card (claim): any other answer loses.
    A site press on a typed change's card with no signed tap is refused once signed taps have been seen; before the
    first, it is taken as it was, so an App installed ahead of the link and page breaks nothing."""
    got = approvals.parse_callback_data(str(press.get("custom_id", ""))[2:])
    if got is None or press.get("signed") is True:
        return ""
    if ledger.get_meta(f"site_change_held:{got[1]}") is not None:
        return HELD
    if press.get("app") != handover.SITE_APP or ledger.get_meta(SEEN) is None:
        return ""
    a = _open(ledger.db, got[1], ledger.now())
    return UNSIGNED if a is not None and typed_on_site(ledger, a["job_id"]) else ""


class Change:
    """The kind "change" (site_taps.Kind). `press`: the controller's taking of a tap on a card: (outcome, words)."""

    def __init__(self, ledger, press: Callable[[dict], tuple[str, str]]):
        self.ledger, self.press = ledger, press

    def _strings(self, nonce: str) -> tuple[str, ...] | None:
        try:
            got = json.loads(self.ledger.get_meta(f"site_change:{nonce}") or "null")
        except ValueError:
            return None
        return tuple(got) if isinstance(got, list) and got and all(isinstance(x, str) for x in got) else None

    def find(self, id: str) -> Offer | None:
        strings = self._strings(id)
        if strings is None or not _live(_open(self.ledger.db, id, self.ledger.now()), self.ledger.now()):
            return None
        return Offer(strings, frozenset(ANSWERS))

    def claim(self, tap: Tap, db) -> Word | str:
        """The card is held for this tap in the write that keeps the tap's id: any other answer loses (refusal)."""
        held = f"site_change_held:{tap.id}"
        if not _live(_open(db, tap.id, self.ledger.now()), self.ledger.now()) or self.ledger.get_meta(held) is not None:
            return Word("nothing", GONE)
        self.ledger.set_meta(held, f"{tap.device}:{tap.nonce}", db)
        if self.ledger.get_meta(SEEN) is None:
            self.ledger.set_meta(SEEN, self.ledger.now().isoformat(), db)
        return LINE if tap.answer == "do" else ""

    @staticmethod
    def _press_id(tap: Tap) -> int:
        return handover.SITE_ID_MIN + int(tap.nonce[:13], 16)

    def _give_back(self, tap: Tap) -> None:
        """The card is open to any answer again, if this tap is the one holding it."""
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=? AND value=?",
                       (f"site_change_held:{tap.id}", f"{tap.device}:{tap.nonce}"))

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        """His answer, taken as a tap in Discord is. The card is always given back: used up when it went, open again
        when it didn't, so one failed read of Discord never leaves a change that can't be answered."""
        a = _open(self.ledger.db, tap.id, self.ledger.now())
        why = stands()
        if why:
            self._give_back(tap)
            return Word("refused", f"That tap wasn't taken: {why}. The card is still open.")
        if a is None or a["message_id"] is None:
            self._give_back(tap)
            return Word("nothing", GONE)
        action = "a" if tap.answer == "do" else "d"
        got, said = self.press({"id": str(self._press_id(tap)), "token": "", "app": handover.SITE_APP, "signed": True,
                                "custom_id": f"k:{action}:{tap.id}", "message_id": str(a["message_id"])})
        self._give_back(tap)
        if got == "ok":
            return Word("sending" if tap.answer == "do" else "declined")
        return Word("refused", f"That tap wasn't taken: {render.plain(said) or 'the card turned it down'}")

    def found(self, tap: Tap) -> Word | None:
        """A tap claimed before a stop: sure at once, from the records, and never a calendar write. His answer and the
        request's approval are one write: used up by this tap, it went (the run settles its own cut-off write by
        reading the calendar). Still open: nothing was or will be done (no journal replays it); it is given back."""
        a = _open(self.ledger.db, tap.id, self.ledger.now())
        self._give_back(tap)
        if a is not None and a["consumed_at"] is not None and a["consumed_update_id"] == self._press_id(tap) \
                and a["outcome"] in ANSWERS.values():
            return Word("sending" if a["outcome"] == "approve" else "declined")
        return Word("error", NOT_DONE if _live(a, self.ledger.now()) else GONE)

"""A calendar change he typed on his site: his signed tap on the exact change is what does it (site_taps.py).

Typed words prove nothing: the change Cain hands over for them always waits on a card (runner, the "site" flag). The
card goes to the link with its id and the strings his page shows; his device signs the id, his answer and a digest of
the strings. This kind finds the open card by that id and takes the tap as a tap in Discord is taken, once. The card
in Discord stays and closes when either is used. A fresh card (the event changed) has a new id.
"""
from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime, timedelta

from . import approvals, effects, handover, render
from .site_taps import Offer, Tap, Word

KIND = "change"
ANSWERS = {"do": "approve", "not": "decline"}
LINE = "you tapped Do it on your site for the change on the card above."
GONE = "That tap wasn't taken: that card isn't open any more. A newer card under your message is the one to tap."
NOT_DONE = "That tap didn't go through and nothing changed. The card is still open."
HELD = "Not taken: that card is being answered from his site right now. Nothing more was done."
UNSIGNED = ("Not taken: on his site this card is answered only with Do it or Not now under his message, which his "
            "device signs. The card in Discord works as ever. Nothing changed.")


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


class Unshown(Exception):
    """A change has something his site can't show him whole: no offer there, and the card in Discord says so.
    It carries one of WHY's keys, never words of its own: nothing of a change or an error is written into a card."""


WHY = {
    "time": "a time that can't be read",
    "zone": "a time with no zone",
    "date": "a date that can't be read",
    "detail": "a detail your site can't show yet",
    "event": "the event it is for, which can't be read",
}


def unshown_line(key=None) -> str:
    """The card's line for it: the App's own fixed words, picked by one of WHY's keys (anything else: the plainest)."""
    return (f"On your site this card can't be answered: it has {WHY.get(key if isinstance(key, str) else None, WHY['detail'])}. "
            "Its buttons here in Discord work as ever.")


def _why(e: Unshown) -> str:
    """Which of WHY's keys it carries; whatever else it holds is never read out."""
    key = e.args[0] if e.args else None
    return key if isinstance(key, str) and key in WHY else "detail"


# Every field of a change the writer may read (effects._CHANGE_KEYS and "kind", "every"). One not here: Unshown.
FIELDS = ("op", "title", "calendar", "dates", "start", "end", "days", "until", "every", "kind", "location")
_DAYS = {"MO": "Mon", "TU": "Tue", "WE": "Wed", "TH": "Thu", "FR": "Fri", "SA": "Sat", "SU": "Sun"}


def _clock(text, tz) -> str:
    """A time in his home time; when it was written in another zone, that too. A day stays a day."""
    text = str(text)
    if "T" not in text:
        return text
    try:
        at = datetime.fromisoformat(text)
    except ValueError:
        raise Unshown("time") from None
    if at.utcoffset() is None:
        raise Unshown("zone")
    home = at.astimezone(tz)
    said = f"{home:%Y-%m-%d %H:%M}" + (f":{home:%S}" if home.second else "")
    return said if home.utcoffset() == at.utcoffset() else f"{said} your time (written as {at:%H:%M} UTC{at:%z})"


def _day(text) -> str:
    if "T" in str(text) or " " in str(text).strip():   # a time in an end date would be left out of what he signs
        raise Unshown("detail")
    try:
        d = datetime.fromisoformat(str(text))
    except ValueError:
        raise Unshown("date") from None
    return f"{d:%b} {d.day}, {d.year}"


def _one(c: dict, tz) -> str:
    """One change, every field of it, in words."""
    odd = sorted(str(k) for k in c if k not in FIELDS) + sorted(k for k in FIELDS if not isinstance(c.get(k, ""), str))
    if odd:
        raise Unshown("detail")
    parts = [f'{c.get("op")} "{c.get("title")}" on {str(c.get("calendar")).capitalize()}']
    if c.get("dates"):
        parts.append(f'on {c["dates"]}')
    parts += [f"{name} {_clock(c[k], tz)}" for k, name in (("start", "starts"), ("end", "ends")) if c.get(k)]
    if c.get("op") == "add_series":
        n = c.get("every") or "1"
        parts.append(f'repeats every {"week" if n == "1" else n + " weeks"} on '
                     + ", ".join(_DAYS.get(d, d) for d in str(c.get("days")).split(","))
                     + (f' until {_day(c["until"])}' if c.get("until") else " with no end date"))
    else:
        parts += [f"{name} {c[k]}" for k, name in (("days", "days"), ("every", "every")) if c.get(k)]
        if c.get("until"):
            parts.append(f'until {_day(c["until"])}')
    parts += [f"{name} {c[k]}" for k, name in (("kind", "kind"), ("location", "at")) if c.get(k)]
    return "Exactly: " + "; ".join(parts)


def _exact(ledger, a, tz) -> list[str]:
    """All the write rests on: every field of each change, and each event it was bound to. Unshown when it can't."""
    out = [_one(c, tz) for c in json.loads(a["params_json"]).get("changes") or []]
    try:
        bound = (json.loads(ledger.get_meta(f"calendar_change_bound:{a['id']}") or "{}").get("bound")) or []
    except ValueError:
        raise Unshown("event") from None
    out += [f'The event as it is now: "{b.get("title")}", {_clock(b.get("start"), tz)}, '
            f'{str(b.get("calendar")).capitalize()}' for b in bound]
    return out


def offer(ledger, text: str, buttons, tz) -> dict | str | None:
    """For a card as it goes out: what his site shows for it, or None when it is no card of a change typed there: the
    card's lines as sent, all the write rests on (_exact), and the answers as worded. Kept, for the tap's check.
    A card of such a change that his site can't show whole: the line that says so on the card (unshown_line)."""
    for row in buttons or []:
        for b in row:
            got = approvals.parse_callback_data(str(b[1])) if len(b) > 1 else None
            if got is None or got[0] != "approve":
                continue
            a = _open(ledger.db, got[1], ledger.now())
            if a is None or not typed_on_site(ledger, a["job_id"]):
                return None
            try:
                exact = _exact(ledger, a, tz)
            except Unshown as e:
                return unshown_line(_why(e))
            strings = [line.strip() for line in render.plain(text).splitlines() if line.strip()] + exact \
                + ["Answers: " + " / ".join(str(x[0]) for x in row)]
            ledger.set_meta(f"site_change:{got[1]}", json.dumps(strings))
            return {"kind": KIND, "id": got[1], "strings": strings, "answers": sorted(ANSWERS)}
    return None


def refusal(ledger, press: dict, signed: bool = False) -> str:
    """Why a press on a card can't be taken, or "". `signed`: this file's own press for a tap it claimed, said by
    the caller apart from the press (nothing in a press can say it). A signed tap holds the card (claim): any other answer loses. A press
    from his site on a typed change's card with no signed tap behind it is refused, from the first day."""
    got = approvals.parse_callback_data(str(press.get("custom_id", ""))[2:])
    if got is None or signed:
        return ""
    if _held(ledger, got[1]):
        return HELD
    if press.get("app") != handover.SITE_APP:
        return ""
    a = _open(ledger.db, got[1], ledger.now())
    return UNSIGNED if a is not None and typed_on_site(ledger, a["job_id"]) else ""


HOLD = timedelta(minutes=2)       # a hold older than this is no hold: the tap that set it is settled by `found`


def _held(ledger, nonce: str) -> bool:
    try:
        at = datetime.fromisoformat((ledger.get_meta(f"site_change_held:{nonce}") or "").split(" ", 1)[0])
    except ValueError:
        return False
    return timedelta(0) <= ledger.now() - at < HOLD


class Change:
    """The kind "change" (site_taps.Kind). `press`: the controller's taking of a tap on a card: (outcome, words)."""

    def __init__(self, ledger, press: Callable[[dict], tuple[str, str]]):
        self.ledger, self.press = ledger, press
        self._acting: set[str] = set()       # taps whose act is running: `found` waits for it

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
        now = self.ledger.now()
        if not _live(_open(db, tap.id, now), now):
            return Word("nothing", GONE)
        # The check and the set are one statement: taken only when no hold stands (none, or one run out).
        took = db.execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value "
            "WHERE substr(meta.value, 1, instr(meta.value, ' ') - 1) < ?",
            (f"site_change_held:{tap.id}", f"{now.isoformat()} {tap.device}:{tap.nonce}",
             (now - HOLD).isoformat())).rowcount == 1
        if not took:
            return Word("nothing", GONE)
        return LINE if tap.answer == "do" else ""

    @staticmethod
    def _press_id(tap: Tap) -> int:
        return handover.SITE_ID_MIN + int(tap.nonce[:13], 16)

    def _give_back(self, tap: Tap) -> None:
        """The card is open to any answer again, if this tap is the one holding it."""
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=? AND value LIKE ?",
                       (f"site_change_held:{tap.id}", f"% {tap.device}:{tap.nonce}"))

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        """His answer, taken as a tap in Discord is. The card is always given back: used up, or open again."""
        self._acting.add(tap.nonce)
        try:
            a = _open(self.ledger.db, tap.id, self.ledger.now())
            why = stands()
            if why:
                return Word("refused", f"That tap wasn't taken: {why}. The card is still open.")
            if a is None or a["message_id"] is None:
                return Word("nothing", GONE)
            action = "a" if tap.answer == "do" else "d"
            got, said = self.press({"id": str(self._press_id(tap)), "token": "", "app": handover.SITE_APP,
                                    "custom_id": f"k:{action}:{tap.id}", "message_id": str(a["message_id"])})
        finally:
            self._acting.discard(tap.nonce)
            self._give_back(tap)
        if got == "ok":
            return Word("sending" if tap.answer == "do" else "declined")
        return Word("refused", f"That tap wasn't taken: {render.plain(said) or 'the card turned it down'}")

    def found(self, tap: Tap) -> Word | None:
        """A tap claimed before a stop: sure at once, from the records. His answer and the request's approval are one
        write: used up by this tap, it went. Still open: nothing was or will be done, and it is given back."""
        if tap.nonce in self._acting:
            raise RuntimeError("its act is still running")     # asked again: nothing is settled or given back yet
        a = _open(self.ledger.db, tap.id, self.ledger.now())
        self._give_back(tap)
        if a is not None and a["consumed_at"] is not None and a["consumed_update_id"] == self._press_id(tap) \
                and a["outcome"] in ANSWERS.values():
            return Word("sending" if a["outcome"] == "approve" else "declined")
        return Word("error", NOT_DONE if _live(a, self.ledger.now()) else GONE)

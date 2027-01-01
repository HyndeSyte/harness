"""When a device of his stops being able to change his calendar from his site. site_taps.py and site_words.py say who may
tap; this file says when that ends: his "Remove this device" under a line in Discord, or a pause once a device made LIMIT
changes WITHIN an hour, which only his "Go on" in Discord ends. An answer to an invitation counts as a change: each one can
send a mail. Both are read before a change starts and again right before each of its writes (calendar_change).
An ordinary press from his site counts like a signed tap (site_press.py keeps whose it was, and counts it when he presses).
A tap of his in Discord never comes from a device and is never held up here.

In the ledger's meta, so a restart forgets nothing:
- site_change_by:<proposal> = {"device", "press", "label", "counts"}: the site tap that took a card, kept in the write
  that claims it. It holds only when that very tap used the card up: a card answered in Discord is nobody's device.
- site_pause:<device> = {"id", "n", "label", "told"}. No time ends it, so no clock does. An unreadable one is a pause.
- site_from:<job> = the device a request was typed on, "" when Cain's link couldn't say."""
from __future__ import annotations

import json
import logging
import re
import secrets
from collections.abc import Callable
from datetime import datetime, timedelta

from . import effects, handover, scrub, site_words
from .cain_relay import LinkError
from .discord_api import DiscordError, components
from .ledger import iso

log = logging.getLogger(__name__)

# A card his site can answer is one change on one day (site_change._one_day), a tap each. The longest list one message
# may hold is 12 (effects.MAX_CHANGES), so a season's whole list and eight more in one sitting stay under it.
LIMIT, WITHIN = 20, timedelta(hours=1)
AGAIN = timedelta(minutes=1)               # before a message Discord didn't take is tried again
REMIND = timedelta(days=1)                 # a paused device that tries again after this long: he is asked again
OFF, ON = "k:dev:off:", "k:dev:on:"
REMOVE_LABEL, GO_ON_LABEL = "Remove this device", "Go on"

# Each follows "because", and a full stop follows it.
REMOVED = "it came from a device that may not change your calendar any more"
PAUSED = (f"it came from a device that is paused: it made {LIMIT} changes or answers within an hour. Tap Go on in my "
          "message about it, then say the change once more")
# On a card that comes back, when what he tapped can't go on from that device any more.
BACK = "Not done yet: the device you tapped on was removed or paused. Tap Apply in Discord to do it."
# Said on his site, under his tap: what he tapped stays open there.
PAUSED_HERE = ("That tap wasn't taken: this device is paused, because it made {n} changes or answers within an hour. "
               "To go on, tap Go on in my message in Discord. What you tapped is still open, and Undo still works.")
ONLY_DISCORD = "That button is tapped in Discord only."


def _json(ledger, key: str) -> dict | None:
    """None when there is no such row; {} when it can't be read."""
    raw = ledger.get_meta(key)
    try:
        got = json.loads(raw) if raw is not None else None
    except ValueError:
        got = {}
    return got if got is None or isinstance(got, dict) else {}


def _name(device: str, label=None) -> str:
    return f"{label or 'That device'} (ID {site_words.code(device)})"


def _devices(ledger) -> site_words.Devices:
    return site_words.Devices(ledger, None, None, None)      # its rows only: nothing here asks Discord


def mark(ledger, proposal: str, tap, press: int, db) -> None:
    ledger.set_meta(f"site_change_by:{proposal}", json.dumps(
        {"device": tap.device, "press": press, "label": tap.label, "counts": True}), db)


NOBODY = {"device": "", "label": None}     # what can't be read: a device that counts for nothing


def _by(ledger, proposal: str) -> dict:
    """The site tap or press that took this change, or {}: his tap in Discord, or none."""
    by = _json(ledger, f"site_change_by:{proposal}")
    if by == {}:
        return NOBODY
    took = [r[0] for r in ledger.db.execute("SELECT consumed_update_id FROM approvals WHERE proposal_id=? AND "
                                            "consumed_update_id IS NOT NULL", (proposal,)).fetchall()]
    if by and by.get("press") in took:
        return by
    if not took:                               # no card of its own: a button elsewhere set it going (carry)
        job = ledger.db.execute("SELECT job_id FROM proposals WHERE id=?", (proposal,)).fetchone()
        press = ledger.get_meta(f"site_press_job:{job[0]}") if job else None
        if press and press.startswith("of:"):  # the App put an earlier change forward again (runner.recard)
            return _by(ledger, press[3:])
        took = [press]
    return next((got for got in (_press(ledger, press) for press in took) if got), {})


def _press(ledger, press) -> dict:
    """Whose ordinary press this was, or {}: not one from his site. It was counted at the press, so not again here."""
    raw = ledger.get_meta(f"site_press:{press}") if press else None
    if raw is None:
        return NOBODY if press and handover.SITE_ID_MIN <= int(press) < handover.SITE_ID_MAX else {}
    try:
        got = json.loads(raw.partition(" ")[2])
        return {"device": str(got["device"]), "label": got.get("label"), "counts": False, "pressed": True}
    except (ValueError, TypeError, KeyError):
        return NOBODY


def _pressed(ledger, kind: str, target: str):
    """The tap that last used a button of this kind and target."""
    r = ledger.db.execute("SELECT consumed_update_id FROM choices WHERE kind=? AND target=? AND consumed_update_id IS NOT "
                          "NULL ORDER BY consumed_at DESC, rowid DESC LIMIT 1", (kind, target)).fetchone()
    return r[0] if r else None


def button(ledger, kind: str, target: str) -> str:
    """Whose press used that button last, as a job keeps it (site_press_job)."""
    return str(_pressed(ledger, kind, target) or "")


def carry(ledger, job: str, kind: str, target: str, db) -> None:
    """This job writes on his tap on that button, with no card of its own: whose press it was goes along."""
    ledger.set_meta(f"site_press_job:{job}", button(ledger, kind, target), db)


def from_site(ledger, kind: str, target: str) -> bool:
    """Whether the tap that last used that button came from his site."""
    return bool(_press(ledger, _pressed(ledger, kind, target)))


def why_button(ledger, kind: str, target: str) -> str:
    """`why` for what a button sets going that isn't a change of its own."""
    return _why(ledger, _press(ledger, _pressed(ledger, kind, target)))


def why(ledger, proposal: str) -> str:
    """Right before a write: why the device it came from can't change his calendar now, or ""."""
    return _why(ledger, _by(ledger, proposal))


def _why(ledger, by: dict) -> str:
    if not by:
        return ""
    if not _devices(ledger)._held(str(by.get("device")), changes=True):
        return REMOVED
    return PAUSED if ledger.get_meta(f"site_pause:{by['device']}") is not None else ""


def before(ledger, proposal: str) -> str:
    """The same, before a change starts: this is where a device that has reached LIMIT stops."""
    by = _by(ledger, proposal)
    return why(ledger, proposal) or (PAUSED if by and not by.get("pressed") and over(
        ledger, by["device"], by.get("label")) else "")


def written(ledger, device: str) -> int:
    """How many changes from this device were written within the hour, and answers sent. One whose time is ahead of the
    clock counts too, so a clock set back takes none away."""
    n = sum(1 for _ in _answers(ledger, device)) + sum(1 for _ in _presses(ledger, device))
    for r in ledger.db.execute(
            "SELECT c.proposal_id FROM calendar_changes c WHERE c.created_at>? AND ("
            "c.undo_state!='none' OR c.undo_json!='[]'"
            " OR c.state IN ('sending', 'settling', 'unverified', 'lapsed', 'landed_late'))",
            (iso(ledger.now() - WITHIN),)).fetchall():
        by = _by(ledger, r["proposal_id"])
        n += by.get("device") == device and bool(by.get("counts"))
    return n


def _answers(ledger, device: str):
    """Its answers to invitations of the last hour that count: the tap's own row (site_taps.Taps), its time, and what it
    holds. One that sent nothing isn't there as "sending"."""
    for r in ledger.db.execute("SELECT key, value FROM meta WHERE key>=? AND key<? AND value>?", (
            f"site_tap:{device}:", f"site_tap:{device};", (ledger.now() - WITHIN).isoformat())).fetchall():
        at, _, kept = r["value"].partition(" ")
        kept = json.loads(kept)
        if kept["tap"]["kind"] == "invitation" and kept["word"] == "sending" and kept.get("counts", True):
            yield r["key"], at, kept


def _presses(ledger, device: str):
    """The same of its ordinary presses that could write."""
    for r in ledger.db.execute("SELECT key, value FROM meta WHERE key>='site_press:' AND key<'site_press;' AND value>?", (
            (ledger.now() - WITHIN).isoformat(),)).fetchall():
        at, _, kept = r["value"].partition(" ")
        kept = json.loads(kept)
        if kept["device"] == device and kept["counts"]:
            yield r["key"], at, kept


def over(ledger, device: str, label: str | None) -> str:
    """At a device's next change or answer: pauses one that reached LIMIT. Why it is paused, for his site, or ""."""
    key = f"site_pause:{device}"
    pause = _json(ledger, key)
    if pause is None:
        n = written(ledger, device)
        if n < LIMIT:
            return ""
        pause = {"id": secrets.token_hex(8), "n": n, "label": label, "told": None}
        log.warning("a device on his site is paused: %d changes or answers within an hour", n)
    elif pause.get("id") and not _long_ago(ledger, pause.get("told")):
        return PAUSED_HERE.format(n=pause.get("n") or LIMIT)
    else:
        pause = {"n": LIMIT, "label": label, **pause, "id": pause.get("id") or secrets.token_hex(8), "told": None}
    ledger.pauses_told = False             # Guard.tick
    with ledger.tx() as db:
        ledger.set_meta(key, json.dumps(pause), db)
    return PAUSED_HERE.format(n=pause["n"])


def _long_ago(ledger, told) -> bool:
    try:
        return told is not None and abs(ledger.now() - datetime.fromisoformat(told)) > REMIND
    except (TypeError, ValueError):
        return True


class Guard:
    """The Discord side: the button under each line, the message about a pause, and what a tap on either does.
    `send(text, rows)` posts in his DM; `strip(message)` takes the buttons off a card."""

    def __init__(self, ledger, owner: Callable[[], int], send: Callable[..., object], strip: Callable[[int], object]):
        self.ledger, self.owner, self.send, self.strip = ledger, owner, send, strip
        self._next: datetime | None = None

    @staticmethod
    def button(device: str) -> list[dict]:
        return components([[(REMOVE_LABEL, OFF + device)]])

    def typed(self, job: str, message: str, link) -> None:
        """Which device a request was typed on, asked of the link once."""
        try:
            device = link.site_from(message)
        except (LinkError, AttributeError):                  # too old to know, or not there: closed with any device
            device = None
        self.ledger.set_meta(f"site_from:{job}", device or "")

    def _from(self, job: str) -> str:
        return next((d for d in (self.ledger.get_meta(f"site_from:{j}") for j in (
            job, self.ledger.get_meta(f"job_parent:{job}") or job)) if d), "")

    def tick(self) -> None:
        """Each turn: he hears of a pause until Discord took the message. Looked for after a start and after a pause
        (over), so a turn with none costs no read."""
        if getattr(self.ledger, "pauses_told", False) or self._next and timedelta(0) < self._next - self.ledger.now() <= AGAIN:
            return
        for key, _ in self.ledger.db.execute(
                "SELECT key, value FROM meta WHERE key>='site_pause:' AND key<'site_pause;'").fetchall():
            pause, device = _json(self.ledger, key) or {}, key.split(":", 1)[1]
            if pause.get("told") is not None or not pause.get("id"):
                continue                                     # one that can't be read is made good at its next tap (over)
            try:
                self.send(f"{_name(device, pause.get('label'))} changed your calendar or answered invitations "
                          f"{pause['n']} times from your site within an hour, so I paused it. It can't do either until you "
                          "say so. If that was you, tap Go on. If it wasn't, tap Remove this device. Undo works as before.",
                          components([[(GO_ON_LABEL, f"{ON}{device}:{pause['id']}"), (REMOVE_LABEL, OFF + device)]]))
            except DiscordError as e:
                self._next = self.ledger.now() + AGAIN
                log.warning("the message about a paused device isn't out yet (%s): tried again", scrub.scrub(e.code))
                return
            with self.ledger.tx() as db:
                self.ledger.set_meta(key, json.dumps({**pause, "told": self.ledger.now().isoformat()}), db)
        self.ledger.pauses_told = True

    def press(self, p: dict) -> tuple[str, str] | None:
        """His tap on one of these buttons, also while everything is stopped. None: not one of them."""
        cid = str(p.get("custom_id", ""))
        off, on = re.fullmatch(OFF + "([0-9a-f]{16})", cid), re.fullmatch(ON + "([0-9a-f]{16}):([0-9a-f]{16})", cid)
        if not off and not on:
            return None
        if p.get("app") == handover.SITE_APP:
            return "refused", ONLY_DISCORD
        self._remove(off[1]) if off else self._go_on(on[1], on[2])
        return "ok", ""

    def _remove(self, device: str) -> None:
        devices = _devices(self.ledger)
        row, paused = devices._row(device), _json(self.ledger, f"site_pause:{device}") or {}
        had = row.get("state") != "off"
        devices.turn_off(device)                             # first, and by itself: from here nothing of it is written
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=?", (f"site_pause:{device}",))
        n = self._close(device)
        name = _name(device, row.get("label") or paused.get("label"))
        cards = "" if not n else (" The change still waiting for your tap is closed too." if n == 1 else
                                  f" The {n} changes still waiting for your tap are closed too.")
        if not had:
            self._say(f"{name} was already off: it can't change your calendar.{cards}")
            return
        self._say(f"Removed. {name} can't change your calendar or answer invitations any more.{cards} Your other devices "
                  "work as before. It can't ask for your thumbs up again. It can still open your site: to end that too, ask "
                  "me here to forget it. After that you can add it again, as a new device.")

    def _go_on(self, device: str, id: str) -> None:
        pause = _json(self.ledger, f"site_pause:{device}")
        if pause is None or pause.get("id") != id:
            self._say(f"{_name(device)} isn't on that pause any more, so nothing changed.")
            return
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=?", (f"site_pause:{device}",))
            # What it wrote so far is said for: the count starts over.
            for r in db.execute("SELECT m.key FROM meta m JOIN calendar_changes c ON m.key='site_change_by:'||"
                                "c.proposal_id WHERE c.created_at>?", (iso(self.ledger.now() - WITHIN),)).fetchall():
                by = _json(self.ledger, r["key"]) or {}
                if by.get("device") == device:
                    self.ledger.set_meta(r["key"], json.dumps({**by, "counts": False}), db)
            for key, at, kept in [*_answers(self.ledger, device), *_presses(self.ledger, device)]:
                self.ledger.set_meta(key, f"{at} {json.dumps({**kept, 'counts': False})}", db)
            self._say(f"{_name(device, pause.get('label'))} can change your calendar and answer invitations again. What it was "
                      "stopped at wasn't done. If its card is still open, its buttons work now. If not, say the change once more.", db)

    def _say(self, text: str, db=None) -> None:
        self.ledger.enqueue(chat_id=self.owner(), kind="alert", text=text, db=db)

    def _close(self, device: str) -> int:
        """Closes the open cards of changes typed on this device, and those whose device isn't known. A card that comes
        up later needs a tap of his own on another device or in Discord, like any other."""
        from .site_change import typed_on_site               # it reads this file too
        n, now = 0, iso(self.ledger.now())
        for p in self.ledger.db.execute("SELECT id, job_id FROM proposals WHERE effect_type=? AND state='proposed'",
                                        (effects.CALENDAR_CHANGE,)).fetchall():
            if not typed_on_site(self.ledger, p["job_id"]) or self._from(p["job_id"]) not in (device, ""):
                continue
            with self.ledger.tx() as db:
                cards = [r[0] for r in db.execute("SELECT message_id FROM approvals WHERE proposal_id=? AND consumed_at IS "
                                                  "NULL AND message_id IS NOT NULL", (p["id"],)).fetchall()]
                db.execute("UPDATE approvals SET consumed_at=?, outcome='removed' WHERE consumed_at IS NULL AND proposal_id=?",
                           (now, p["id"]))
                db.execute("UPDATE proposals SET state='cancelled' WHERE id=?", (p["id"],))
                self.ledger.transition(p["job_id"], "cancelled", receipt=json.dumps({"reason": "device removed"}), db=db)
            n += 1
            for card in cards:
                try:
                    self.strip(card)
                except Exception as e:                       # noqa: BLE001: the card is dead either way
                    log.warning("a closed card's buttons couldn't be taken off: %s", type(e).__name__)
        return n

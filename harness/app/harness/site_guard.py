"""When a device of his stops being able to change his calendar from his site. site_taps.py and site_words.py say who may
tap; this file says when that ends: his "Remove this device" under a line in Discord. It is read before a change starts and
again right before each of its writes (calendar_change). A tap of his in Discord never comes from a device and is never
held up here.

In the ledger's meta, so a restart forgets nothing:
- site_change_by:<proposal> = {"device", "press", "label"}: the site tap that took a card, kept in the write
  that claims it. It holds only when that very tap used the card up: a card answered in Discord is nobody's device.
- site_from:<job> = the device a request was typed on, "" when Cain's link couldn't say."""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable

from . import effects, handover, site_words
from .cain_relay import LinkError
from .discord_api import components
from .ledger import iso

log = logging.getLogger(__name__)

OFF = "k:dev:off:"
REMOVE_LABEL = "Remove this device"

# Follows "because", and a full stop follows it.
REMOVED = "it came from a device that may not change your calendar any more"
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
        {"device": tap.device, "press": press, "label": tap.label}), db)


def _by(ledger, proposal: str) -> dict:
    """The site tap that took this change, or {}."""
    by = _json(ledger, f"site_change_by:{proposal}")
    if not by:
        return {} if by is None else {"device": "", "label": None}      # unreadable: a device that counts for nothing
    took = ledger.db.execute("SELECT 1 FROM approvals WHERE proposal_id=? AND consumed_update_id=?",
                             (proposal, by.get("press"))).fetchone()
    return by if took else {}


def why(ledger, proposal: str) -> str:
    """Right before a write: why the device it came from can't change his calendar now, or ""."""
    by = _by(ledger, proposal)
    if not by:
        return ""
    return "" if _devices(ledger)._held(str(by.get("device")), changes=True) else REMOVED


class Guard:
    """The Discord side: the button under each line, and what a tap on it does.
    `send(text, rows)` posts in his DM; `strip(message)` takes the buttons off a card."""

    def __init__(self, ledger, owner: Callable[[], int], send: Callable[..., object], strip: Callable[[int], object]):
        self.ledger, self.owner, self.send, self.strip = ledger, owner, send, strip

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

    def press(self, p: dict) -> tuple[str, str] | None:
        """His tap on that button, also while everything is stopped. None: not that one."""
        off = re.fullmatch(OFF + "([0-9a-f]{16})", str(p.get("custom_id", "")))
        if not off:
            return None
        if p.get("app") == handover.SITE_APP:
            return "refused", ONLY_DISCORD
        self._remove(off[1])
        return "ok", ""

    def _remove(self, device: str) -> None:
        devices = _devices(self.ledger)
        row = devices._row(device)
        had = row.get("state") != "off"
        devices.turn_off(device)                             # first, and by itself: from here nothing of it is written
        n = self._close(device)
        name = _name(device, row.get("label"))
        cards = "" if not n else (" The change still waiting for your tap is closed too." if n == 1 else
                                  f" The {n} changes still waiting for your tap are closed too.")
        if not had:
            self._say(f"{name} was already off: it can't change your calendar.{cards}")
            return
        self._say(f"Removed. {name} can't change your calendar or answer invitations any more.{cards} Your other devices "
                  "work as before. It can't ask for your thumbs up again. It can still open your site: to end that too, ask "
                  "me here to forget it. After that you can add it again, as a new device.")

    def _say(self, text: str) -> None:
        self.ledger.enqueue(chat_id=self.owner(), kind="alert", text=text)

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

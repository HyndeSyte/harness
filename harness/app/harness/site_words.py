"""This App's own list of the devices that may change his calendar from his site.

The link's word is never enough:

- a device gets on that list only by his thumbs up on a message this App posted in his DM and reads back
  from Discord itself: the bot's, never edited, the exact words, his account among the thumbs up;
- the link can only take a device away.
"""
from __future__ import annotations

import base64
import binascii
import json
from dataclasses import dataclass
from datetime import datetime, timedelta

from .discord_api import DiscordError

ASK_AGAIN = timedelta(minutes=10)      # a new thumbs-up message at most this often
ASK_REMOVED = timedelta(days=1)        # the same once a device was removed, or he took its thumbs up off
THUMBS_UP = "\U0001F44D"


class NotHis(Exception):
    """Why this isn't taken as his message: words for Cain."""


@dataclass(frozen=True)
class Signed:
    device: str
    key: str                           # the device's raw public key, base64, as the link gave it
    nonce: str
    at: datetime
    label: str


def _b64(text) -> bytes:
    if not isinstance(text, str) or len(text) > 16384:
        raise NotHis("the signed message isn't one")
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        raise NotHis("the signed message isn't one") from None


def same_key(key) -> str:
    """A key as its bytes say it, so the same key written another way in base64 is still the same key."""
    try:
        return base64.b64encode(_b64(key)).decode()
    except NotHis:
        return ""


def code(device: str) -> str:
    """A device's ID as he reads it (his site calls it "This device's ID"; "code" is only the 6 digits of the
    card that adds a device): its whole id (the start of its key's SHA-256, which the device works out
    from its own key and shows on his site by itself), in fours."""
    return " ".join(device[i:i + 4] for i in range(0, len(device), 4))


# What a thumbs up gives, in the words he put it on. It counts for changes only under these: the older words named none.
GIVES = "A thumbs up lets a tap on it add, move and remove events and answer invitations"


def ask_text(s: Signed) -> str:
    # The ID leads: it is the one thing here his device vouches for. The label is the link's word, said as such.
    # And it says what a thumbs up gives: this is the one choice of which device may change his calendar (site_guard.py).
    return (f"This device's ID: {code(s.device)}. Let this device change your calendar from your site? Your site says it "
            f"is {s.label}. {GIVES}, until you remove it. "
            "Give it only if \"This device's ID\" under the message box on its screen now shows exactly these "
            "characters. A different ID, or not you: leave this alone.")


def told_text(mark: dict, what: str) -> str:
    """This App's own line in his DM for a change made from his site, so he hears of it whatever the link does."""
    # `undo` is set by this App alone, on the line about an undo itself (controller._site_tell) or a tap those
    # words don't take back (site_taps.Taps._take).
    return (f"From your site on {mark.get('label') or 'a device'} (ID {code(str(mark.get('device') or ''))}): "
            f"{what}"
            + ("" if mark.get("undo") else " If that wasn't you, say \"undo that\" here."))


class Devices:
    """This App's own list of the devices that may change his calendar from his site, in the ledger's meta:
    site_device:<id> = {"key", "state": "asked" | "listed" | "removed" | "off", "ask": the message asking, "text": its
    words, "label", "at": when it was asked, or his thumbs up was found taken off, "quiet": once either happened to it, when a
    new message may go}. "removed": the link said the device isn't added at his site. The row stays, so
    the key is still his and nothing else can take its place, and it counts for nothing until his thumbs up on a
    NEW message: the first goes at once, so a slip costs him nothing, and the next ASK_REMOVED after it, however
    often the link says removed. Taken off, it is "asked" once more: his thumbs up back on the same message counts,
    and a new one waits ASK_REMOVED. "off": his own Remove this device (site_guard.py). Nothing here brings that back
    and no message asks about it: added to his site again it has a new key, so it is a new device here.

    `changes`: it is to change his calendar, not only to answer an invitation. A thumbs up on a message that didn't say
    so (GIVES) isn't one for that: he is asked once more, in the words of now."""

    def __init__(self, ledger, api, dm, owner):
        self.ledger, self.api, self.dm, self.owner = ledger, api, dm, owner

    def _row(self, device: str) -> dict:
        try:
            row = json.loads(self.ledger.get_meta(f"site_device:{device}") or "{}")
        except ValueError:
            row = {}
        return row if isinstance(row, dict) else {}

    def _held(self, device: str, key: str | None = None, changes: bool = False) -> bool:
        """On the list as the ledger has it. No gate rests on this alone: see stands."""
        row = self._row(device)
        return row.get("state") == "listed" and (key is None or row.get("key") == same_key(key)) \
            and (not changes or GIVES in str(row.get("text")))

    def removed(self, device: str) -> None:
        """The link says this device isn't added at his site: it counts for nothing here until a new thumbs up."""
        row = self._row(device)
        if row.get("state") in ("asked", "listed"):
            with self.ledger.tx() as db:
                self.ledger.set_meta(f"site_device:{device}", json.dumps(
                    {"quiet": self.ledger.now().isoformat(), **row, "state": "removed"}), db)
                self.ledger.event("site_device_removed", {"device": device}, db=db)

    def turn_off(self, device: str) -> None:
        """His own Remove this device, whatever the row held."""
        with self.ledger.tx() as db:
            self.ledger.set_meta(f"site_device:{device}", json.dumps({**self._row(device), "state": "off"}), db)
            self.ledger.event("site_device_off", {"device": device}, db=db)

    def is_off(self, device: str) -> bool:
        return self._row(device).get("state") == "off"

    def is_removed(self, device: str) -> bool:
        return self._row(device).get("state") == "removed"

    def drop(self, device: str, **over) -> None:
        now = self.ledger.now().isoformat()
        with self.ledger.tx() as db:
            self.ledger.set_meta(f"site_device:{device}", json.dumps(
                {"quiet": now, **self._row(device), "state": "asked", "at": now, **over}), db)
            self.ledger.event("site_device_dropped", {"device": device}, db=db)

    def stands(self, device: str, key: str | None, changes: bool = False) -> bool:
        """Right before a write: listed, and his thumbs up still on the message that listed it, read just now.
        Taken off, the device is off the list. Raises the API's error when Discord can't be read."""
        row = self._row(device)
        if not self._held(device, key, changes):
            return False
        if not self._thumbed(device, row):
            self.drop(device)
            return False
        return True

    def _thumbed(self, device: str, row: dict) -> bool:
        """His thumbs up on the very message this App posted for this key, read from Discord just now."""
        channel = self.dm()
        if not row.get("ask"):
            return False
        try:
            m = self.api.message(channel, row["ask"])
        except DiscordError as e:
            if e.code != 404:
                raise
            self.drop(device, ask="")      # the message is gone: a new one is asked for
            return False
        if not isinstance(m, dict) or m.get("edited_timestamp") or m.get("content") != row.get("text") \
                or str((m.get("author") or {}).get("id")) != str(self.api.bot_id()):
            return False
        for r in m.get("reactions") or []:
            name = str((r.get("emoji") or {}).get("name") or "")
            if name.startswith(THUMBS_UP) and any(
                    str(u.get("id")) == str(self.owner()) for u in self.api.reactors(channel, row["ask"], name)):
                return True
        return False

    def cleared(self, s: Signed, changes: bool = False) -> bool:
        """Whether this device may change his calendar. One not listed is asked for his thumbs up (one message
        at most every ASK_AGAIN). Raises the API's error when Discord can't be read: nothing is decided."""
        row, now = self._row(s.device), self.ledger.now()
        if row and row.get("key") != s.key or row.get("state") == "off":
            return False                   # a row another key holds is never written over, and one he removed never asks
        if row.get("state") == "listed" and self.stands(s.device, s.key, changes):
            return True                    # his thumbs up is read again each time
        if row.get("state") == "asked":
            if self._thumbed(s.device, row):
                with self.ledger.tx() as db:
                    self.ledger.set_meta(f"site_device:{s.device}", json.dumps({**row, "state": "listed"}), db)
                    self.ledger.set_meta(f"site_known:{s.device}", s.key, db)
                    self.ledger.event("site_device_listed", {"device": s.device}, db=db)
                if self._held(s.device, s.key, changes):
                    return True
        # One such message at most every ASK_AGAIN for a device (its own row's time), and one every ASK_AGAIN for
        # all devices this App has never listed, together: nothing can fill his DM with them, and keys a stolen
        # link makes up can't use up the turn of a device he gave his thumbs up before. (A device's very first ask
        # shares the turn with made-up ones and can be delayed by them, never replaced.)
        known = self.ledger.get_meta(f"site_known:{s.device}") == s.key
        if self._wait(s):
            return False
        quiet = {"quiet": (now + ASK_REMOVED).isoformat()} if known or "quiet" in self._row(s.device) else {}
        text = ask_text(s)
        sent = self.api.send(self.dm(), text)
        with self.ledger.tx() as db:
            if not known:
                self.ledger.set_meta("site_device_asked", now.isoformat(), db)
            self.ledger.set_meta(f"site_device:{s.device}", json.dumps(
                {"key": s.key, "state": "asked", "ask": str(sent["id"]), "text": text, "at": now.isoformat(),
                 "label": s.label, **quiet}), db)
            self.ledger.event("site_device_asked", {"device": s.device}, db=db)
        return False

    def _wait(self, s: Signed) -> timedelta:
        """How long until a new message may ask about this device; zero when it may now."""
        row, now, waits = self._row(s.device), self.ledger.now(), [timedelta(0)]

        def until(at, wait=timedelta(0)) -> None:
            try:
                waits.append(datetime.fromisoformat(at) + wait - now)
            except (TypeError, ValueError):
                pass
        if "quiet" not in row:
            until(row.get("at"), ASK_AGAIN)
        elif row["state"] == "asked" and row.get("ask"):
            until(row.get("at"), ASK_REMOVED)
        else:
            until(row["quiet"])
        if self.ledger.get_meta(f"site_known:{s.device}") != s.key:
            until(self.ledger.get_meta("site_device_asked"), ASK_AGAIN)
        return max(waits)

    def no_ask(self, s: Signed) -> timedelta | None:
        """None: the message that asks for his thumbs up for this device is there. Otherwise how long until one can go."""
        row = self._row(s.device)
        return None if row.get("state") == "asked" and row.get("ask") and row.get("key") == s.key else self._wait(s)

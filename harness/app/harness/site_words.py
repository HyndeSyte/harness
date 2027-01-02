"""This App's own list of the devices that may change his calendar from his site.

The link's word is never enough:

- a device gets on that list only by his thumbs up on a message this App posted in his DM and reads back
  from Discord itself: the bot's, never edited, the exact words, his account among the thumbs up;
- the link can only take a device away.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
from collections.abc import Callable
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
ASKS = 1                                   # a row's "gives": this App asked for GIVES itself. Any label can say those words.


def ask_text(s: Signed) -> str:
    # The ID leads: it is the one thing here his device vouches for. The label is the link's word, said as such.
    # And it says what a thumbs up gives: this is the one choice of which device may change his calendar (site_guard.py).
    return (f"This device's ID: {code(s.device)}. Let this device change your calendar from your site? Your site says it "
            f"is {s.label}. {GIVES}, until you remove it. "
            "Give it only if \"This device's ID\" under the message box on its screen now shows exactly these "
            "characters. A different ID, or not you: leave this alone.")


# Put over a message that asked, once it may never count again. No backup reaches it there (Devices._thumbed).
REPLACED = "This message doesn't count any more. I ask about this device in a newer one."


def removed_text(device: str) -> str:
    return f"You removed this device. Its ID was {code(device)}. A thumbs up here doesn't count any more."


def told_text(mark: dict, what: str) -> str:
    """This App's own line in his DM for a change made from his site, so he hears of it whatever the link does."""
    # `undo` is set by this App alone, on the line about an undo itself (controller._site_tell) or a tap those
    # words don't take back (site_taps.Taps._take).
    return (f"From your site on {mark.get('label') or 'a device'} (ID {code(str(mark.get('device') or ''))}): "
            f"{what}"
            + ("" if mark.get("undo") else " If that wasn't you, say \"undo that\" here and you get a button to undo it."))


class Devices:
    """This App's own list of the devices that may change his calendar from his site, in the ledger's meta:
    site_device:<id> = {"key", "state": "asked" | "listed" | "removed" | "off", "ask": the message asking, "text": its
    words, "gives": ASKS, "label", "at": when it was asked, or his thumbs up was found taken off, "quiet": once
    either happened to it, when a new message may go}. "removed": the link said the device isn't added at his site. The row stays, so
    the key is still his and nothing else can take its place, and it counts for nothing until his thumbs up on a
    NEW message: the first goes at once, so a slip costs him nothing, and the next ASK_REMOVED after it, however
    often the link says removed. Taken off, it is "asked" once more: his thumbs up back on the same message counts,
    and a new one waits ASK_REMOVED. "off": his own Remove this device (site_guard.py). Nothing here brings that back
    and no message asks about it: added to his site again it has a new key, so it is a new device here.

    "off" is the end: every other change of a row goes through _move, which looks again and never leaves it. "closing" in
    such a row is what is left to do for it. One whose Remove has come in counts as off already (ledger.removing).
    That also holds when older records are put back: at most one message about a device can count, the one its newest row
    names (mark). His Remove ends that one too, and older records that find it so turn the device off.

    `changes`: it is to change his calendar, not only to answer an invitation. A thumbs up on a message that didn't say
    so (ASKS and GIVES) isn't one for that: he is asked once more, in the words of now."""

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
        kept = same_key(row.get("key"))
        if hashlib.sha256(base64.b64decode(kept)).hexdigest()[:16] != device or key is not None and kept != same_key(key):
            return False                         # its id is the start of its key's hash
        return row.get("state") == "listed" and not self.is_off(device) \
            and (not changes or row.get("gives") == ASKS and GIVES in str(row.get("text")))

    def _going(self, device: str) -> bool:
        return any(d == device for d, _ in tuple(getattr(self.ledger, "removing", ())))

    def _move(self, device: str, event: str, to: Callable[[dict], dict | None], **meta) -> bool:
        """Changes a row to what `to` makes of it as it is now, with `meta` beside it. Not when that is None, or it is off."""
        with self.ledger.tx() as db:
            row = self._row(device)
            new = None if self.was_off(device) else to(row)
            if new is None:
                return False
            for key, value in {f"site_device:{device}": json.dumps(new), **meta}.items():
                self.ledger.set_meta(key, value, db)
            self.ledger.event(event, {"device": device}, db=db)
        return True

    def removed(self, device: str) -> None:
        """The link says this device isn't added at his site: it counts for nothing here until a new thumbs up."""
        self._move(device, "site_device_removed", lambda row: {
            "quiet": self.ledger.now().isoformat(), **row, "state": "removed"} if row.get("state") in ("asked", "listed") else None)

    def turn_off(self, device: str, **more) -> None:
        """His own Remove this device, whatever the row held."""
        with self.ledger.tx() as db:
            self.ledger.set_meta(f"site_device:{device}", json.dumps({**self._row(device), **more, "state": "off"}), db)
            self.ledger.set_meta(f"site_device_off:{device}", self.ledger.now().isoformat(), db)
            self.ledger.event("site_device_off", {"device": device}, db=db)

    def is_off(self, device: str) -> bool:
        return self._going(device) or self.was_off(device)

    def was_off(self, device: str) -> bool:
        """He removed it: its row says so, or the mark beside it."""
        return self._row(device).get("state") == "off" or self.ledger.get_meta(f"site_device_off:{device}") is not None

    def is_removed(self, device: str) -> bool:
        return self._row(device).get("state") == "removed"

    def never(self, device: str) -> bool:
        """He never let it change his calendar, and it isn't removed or paused: no row, one he was only asked about, or a thumbs up that
        doesn't count for changes. Anything that can't be read is not that."""
        raw, row = self.ledger.get_meta(f"site_device:{device}"), self._row(device)
        if not device or self.is_off(device) or self.ledger.get_meta(f"site_pause:{device}") is not None:
            return False
        return raw is None and self.ledger.get_meta(f"site_known:{device}") is None \
            or row.get("state") == "asked" and "quiet" not in row \
            or self._held(device) and not self._held(device, changes=True)

    def drop(self, device: str, **over) -> None:
        now = self.ledger.now().isoformat()
        self._move(device, "site_device_dropped", lambda row: {"quiet": now, **row, "state": "asked", "at": now, **over})

    def stands(self, device: str, key: str | None, changes: bool = False) -> bool:
        """Right before a write: listed, and his thumbs up still on the message that listed it, read just now.
        Taken off, the device is off the list. Raises the API's error when Discord can't be read."""
        row = self._row(device)
        if not self._held(device, key, changes):
            return False
        up = self._thumbed(device, row)
        if not up:
            self.drop(device)
        (getattr(self.ledger, "unread", None) or {}).pop(device, None)       # read since the start (site_guard.Guard.believe)
        return up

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
        if not isinstance(m, dict) or str((m.get("author") or {}).get("id")) != str(self.api.bot_id()):
            return False
        if m.get("content") == removed_text(device):       # he removed it, and these records are from before that
            self.turn_off(device, closing={"had": False, "label": row.get("label"), "n": 0, "cards": [], "older": True})
            self.ledger.pauses_told = False                # Guard.tick does the rest, and says so
        elif m.get("content") == REPLACED:
            self.drop(device, ask="")
        if m.get("edited_timestamp") or m.get("content") != row.get("text"):
            return False
        for r in m.get("reactions") or []:
            name = str((r.get("emoji") or {}).get("name") or "")
            if name.startswith(THUMBS_UP) and any(
                    str(u.get("id")) == str(self.owner()) for u in self.api.reactors(channel, row["ask"], name)):
                return True
        return False

    def mark(self, device: str, text: str) -> None:
        """Puts `text` over the message that asked about this device, so it never counts again. Raises when it isn't there yet."""
        ask = self._row(device).get("ask")
        try:
            if ask:
                self.api.edit(self.dm(), ask, text=text)
        except DiscordError as e:
            if e.code != 404:                              # gone: it can't count either
                raise

    def cleared(self, s: Signed, changes: bool = False) -> bool:
        """Whether this device may change his calendar. One not listed is asked for his thumbs up (one message
        at most every ASK_AGAIN). Raises the API's error when Discord can't be read: nothing is decided."""
        row, now = self._row(s.device), self.ledger.now()
        if row and row.get("key") != s.key or self.is_off(s.device):
            return False                   # a row another key holds is never written over, and one he removed never asks
        if row.get("state") == "listed" and self.stands(s.device, s.key, changes):
            return True                    # his thumbs up is read again each time
        if row.get("state") == "asked":
            if self._thumbed(s.device, row):
                self._move(s.device, "site_device_listed", lambda now: {**row, "state": "listed"} if now == row else None,
                           **{f"site_known:{s.device}": s.key})
                if self._held(s.device, s.key, changes):
                    return True
        elif row.get("state") == "removed" and row.get("ask"):
            self._thumbed(s.device, row)   # his thumbs up there counts no more, but his Remove does, if these records are older
        # One such message at most every ASK_AGAIN for a device (its own row's time), and one every ASK_AGAIN for
        # all devices this App has never listed, together: nothing can fill his DM with them, and keys a stolen
        # link makes up can't use up the turn of a device he gave his thumbs up before. (A device's very first ask
        # shares the turn with made-up ones and can be delayed by them, never replaced.)
        known = self.ledger.get_meta(f"site_known:{s.device}") == s.key
        if self.is_off(s.device) or self._wait(s):
            return False
        quiet = {"quiet": (now + ASK_REMOVED).isoformat()} if known or "quiet" in self._row(s.device) else {}
        text = ask_text(s)
        self.mark(s.device, REPLACED)                      # first: never two that count
        self._move(s.device, "site_device_replaced", lambda row: {**row, "ask": ""} if row.get("ask") else None)
        sent = self.api.send(self.dm(), text)
        self._move(s.device, "site_device_asked", lambda row: {
            "key": s.key, "state": "asked", "ask": str(sent["id"]), "text": text, "gives": ASKS, "at": now.isoformat(),
            "label": s.label, **quiet} if row.get("key") in (None, s.key) else None,
            **({} if known else {"site_device_asked": now.isoformat()}))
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

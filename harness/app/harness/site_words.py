"""This App's own list of the devices that may change his calendar from his site.

The link's word is never enough:

- a device gets on that list only by his thumbs up on a message this App posted in his DM and reads back
  from Discord itself: the bot's, never edited, the exact words, his account among the thumbs up;
- a signed message whose one-time id already came as another copy is refused (once);
- the link can only take a device away.
"""
from __future__ import annotations

import base64
import binascii
import json
from dataclasses import dataclass
from datetime import datetime, timedelta

from .discord_api import DiscordError

SEEN_KEEP = timedelta(days=2)
ASK_AGAIN = timedelta(minutes=10)      # a new thumbs-up message at most this often
ASK_REMOVED = timedelta(days=1)        # for a device the link called removed: asked again at most this often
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


def ask_text(s: Signed) -> str:
    # The ID leads: it is the one thing here his device vouches for. The label is the link's word, said as such.
    return (f"This device's ID: {code(s.device)}. A device asked to change your calendar from your site for the "
            f"first time (your site says it is {s.label}). Give this a thumbs up only if \"This device's ID\" under "
            "the message box on your screen now shows exactly these characters: it lets that device change your own "
            "calendar from your site. A different ID, or not you: leave this alone.")


def told_text(mark: dict, what: str) -> str:
    """This App's own line in his DM for a change made from his site, so he hears of it whatever the link does."""
    # `undo` is set by this App alone, on the line about an undo itself (controller._site_tell): there is nothing
    # left to undo then.
    return (f"From your site on {mark.get('label') or 'a device'} (ID {code(str(mark.get('device') or ''))}): "
            f"{what}"
            + ("" if mark.get("undo") else " If that wasn't you, say \"undo that\" here."))


REMOVED = ("Not done: that device was removed from his site, so it needs his thumbs up again on a new message in "
           "his Discord DM. That message comes at most once a day for one device. Nothing changed.")
WAITING = ("Not done: that device isn't cleared to change his calendar from his site. A message in his Discord DM "
           "asks him for a thumbs up, once for each device; after it, what he asks from that device goes through. "
           "Nothing changed.")


class Devices:
    """This App's own list of the devices that may change his calendar from his site, in the ledger's meta:
    site_device:<id> = {"key", "state": "asked" | "listed" | "removed", "ask": the message asking, "text": its
    words, "at": when it was asked}. "removed": the link said the device isn't added at his site. The row stays, so
    the key is still his and nothing else can take its place, and it counts for nothing until his thumbs up on a
    NEW message, asked at most once every ASK_REMOVED for that device."""

    def __init__(self, ledger, api, dm, owner):
        self.ledger, self.api, self.dm, self.owner = ledger, api, dm, owner

    def _row(self, device: str) -> dict:
        try:
            row = json.loads(self.ledger.get_meta(f"site_device:{device}") or "{}")
        except ValueError:
            row = {}
        return row if isinstance(row, dict) else {}

    def _held(self, device: str, key: str | None = None) -> bool:
        """On the list as the ledger has it. No gate rests on this alone: see stands."""
        row = self._row(device)
        return row.get("state") == "listed" and (key is None or row.get("key") == same_key(key))

    def removed(self, device: str) -> None:
        """The link says this device isn't added at his site: it counts for nothing here until a new thumbs up."""
        row = self._row(device)
        if row.get("state") in ("asked", "listed"):
            with self.ledger.tx() as db:
                self.ledger.set_meta(f"site_device:{device}", json.dumps({**row, "state": "removed"}), db)
                self.ledger.event("site_device_removed", {"device": device}, db=db)

    def is_removed(self, device: str) -> bool:
        return self._row(device).get("state") == "removed"

    def drop(self, device: str) -> None:
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=?", (f"site_device:{device}",))
            self.ledger.event("site_device_dropped", {"device": device}, db=db)

    def stands(self, device: str, key: str | None) -> bool:
        """Right before a write: listed, and his thumbs up still on the message that listed it, read just now.
        Taken off, the device is off the list. Raises the API's error when Discord can't be read."""
        row = self._row(device)
        if not self._held(device, key):
            return False
        if not self._thumbed(row):
            self.drop(device)
            return False
        return True

    def _thumbed(self, row: dict) -> bool:
        """His thumbs up on the very message this App posted for this key, read from Discord just now."""
        channel = self.dm()
        try:
            m = self.api.message(channel, row["ask"])
        except DiscordError as e:
            if e.code != 404:
                raise
            return False                   # the message is gone: asked again, in time
        if not isinstance(m, dict) or m.get("edited_timestamp") or m.get("content") != row.get("text") \
                or str((m.get("author") or {}).get("id")) != str(self.api.bot_id()):
            return False
        for r in m.get("reactions") or []:
            name = str((r.get("emoji") or {}).get("name") or "")
            if name.startswith(THUMBS_UP) and any(
                    str(u.get("id")) == str(self.owner()) for u in self.api.reactors(channel, row["ask"], name)):
                return True
        return False

    def cleared(self, s: Signed) -> bool:
        """Whether this device may change his calendar. One not listed is asked for his thumbs up (one message
        at most every ASK_AGAIN). Raises the API's error when Discord can't be read: nothing is decided."""
        row = self._row(s.device)
        if row.get("state") == "listed":
            # Listed: his thumbs up is read again each time (taken off, it is off the list and asked anew). A row
            # another key holds is never written over.
            if row.get("key") != s.key:
                return False
            if self.stands(s.device, s.key):
                return True
            row = {}
        now = self.ledger.now()
        if row.get("state") == "removed":
            # Removed at his site and said to be back: his old thumbs up no longer counts. A new message, with a
            # new id, at most once every ASK_REMOVED for this device; and never for another key under its id.
            try:
                fresh = now - datetime.fromisoformat(row["at"]) >= ASK_REMOVED
            except (KeyError, TypeError, ValueError):
                fresh = True
            if row.get("key") != s.key or not fresh:
                return False
        if row.get("key") == s.key and row.get("state") == "asked":
            if self._thumbed(row):
                with self.ledger.tx() as db:
                    self.ledger.set_meta(f"site_device:{s.device}", json.dumps({**row, "state": "listed"}), db)
                    self.ledger.set_meta(f"site_known:{s.device}", s.key, db)
                    self.ledger.event("site_device_listed", {"device": s.device}, db=db)
                return True
        # One such message at most every ASK_AGAIN for a device (its own row's time), and one every ASK_AGAIN for
        # all devices this App has never listed, together: nothing can fill his DM with them, and keys a stolen
        # link makes up can't use up the turn of a device he gave his thumbs up before. (A device's very first ask
        # shares the turn with made-up ones and can be delayed by them, never replaced.)
        def recent(at) -> bool:
            try:
                return now - datetime.fromisoformat(at) < ASK_AGAIN
            except (TypeError, ValueError):
                return False
        known = self.ledger.get_meta(f"site_known:{s.device}") == s.key
        if (row.get("key") == s.key and row.get("state") == "asked" and recent(row.get("at"))) \
                or (not known and recent(self.ledger.get_meta("site_device_asked"))):
            return False
        text = ask_text(s)
        sent = self.api.send(self.dm(), text)
        with self.ledger.tx() as db:
            if not known:
                self.ledger.set_meta("site_device_asked", now.isoformat(), db)
            self.ledger.set_meta(f"site_device:{s.device}", json.dumps(
                {"key": s.key, "state": "asked", "ask": str(sent["id"]), "text": text, "at": now.isoformat()}), db)
            self.ledger.event("site_device_asked", {"device": s.device}, db=db)
        return False


def once(ledger, s: Signed, message: str) -> bool:
    """One signed message is one copy: its device and one-time id are written down with the copy it came as. False
    when it already came as another copy. Marks older than SEEN_KEEP go (a message is refused long before that)."""
    key = f"site_seen:{s.device}:{s.nonce}"
    now = ledger.now()
    with ledger.tx() as db:
        had = ledger.get_meta(key)
        if had is not None:
            return had.split(" ", 1)[-1] == message
        db.execute("DELETE FROM meta WHERE key LIKE 'site_seen:%' AND value < ?", ((now - SEEN_KEEP).isoformat(),))
        ledger.set_meta(key, f"{now.isoformat()} {message}", db)
    return True


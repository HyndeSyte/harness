"""A message he typed on his site, as the ground for a calendar change.

A site message reaches his DM only as a copy Cain's link posted, so the device's own signature has to vouch
for it (surface/shared/talk.ts). The link hands the signed message over (cain_relay.site_proof) and this file
checks it. The link's word is never enough:

- the signature is checked here, with the key on this App's own list (Devices);
- a device gets on that list only by his thumbs up on a message this App posted in his DM and reads back
  from Discord itself: the bot's, never edited, the exact words, his account among the thumbs up;
- a message older than FRESH_S, or whose one-time id already came as another copy, is refused;
- the link can only take a device away: before each write it is asked again (controller._site_stands), and
  no answer means no write.

The words are sealed to the link's key, so they are the link's reading: they decide when a card is needed,
never proof. `about`, what he had open when he typed, is a label anyone may have written (an invitation's
title): kept apart, never joined to his words.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from . import p256
from .discord_api import DiscordError

FRESH_S = 5 * 60                       # a signed message older than this is refused
AHEAD_S = 60                           # a device clock this far ahead still counts
SEEN_KEEP = timedelta(days=2)
ASK_AGAIN = timedelta(minutes=10)      # a new thumbs-up message at most this often
ASK_REMOVED = timedelta(days=1)        # for a device the link called removed: asked again at most this often
FIELDS = frozenset({"v", "purpose", "device", "box", "iv", "ct", "at", "nonce"})
THUMBS_UP = "\U0001F44D"
SITE_OPS = ("add", "move", "remove")
ONLY = ("From his site only one event on his own calendar can be added, moved or removed at a time. Family, an "
        "event with guests, a series or several changes go through Discord: tell him to say it there. Nothing "
        "changed.")


class NotHis(Exception):
    """Why this isn't taken as his message: words for Cain."""


@dataclass(frozen=True)
class Signed:
    device: str
    key: str                           # the device's raw public key, base64, as the link gave it
    nonce: str
    at: datetime
    text: str                          # his words, only when his device signed them (bound); else ""
    about: str | None                  # what he had open, exactly as signed; None when none, or when not bound
    label: str
    bound: bool = False                # his words and `about` hashed to what the device signed (said_digest)
    claimed: str = ""                  # not bound: what the link says he typed. Its word only, never his.


def _b64(text) -> bytes:
    if not isinstance(text, str) or len(text) > 16384:
        raise NotHis("the signed message isn't one")
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        raise NotHis("the signed message isn't one") from None


HEAD = ("v", "purpose", "device", "box", "at", "nonce")


def said_head(m: dict) -> str:
    """The part of a message its words are bound to: who sent it, when, and its one-time id, as the site writes
    it (canonical JSON: sorted keys, no spaces)."""
    return json.dumps({k: m[k] for k in HEAD}, sort_keys=True, separators=(",", ":"))


def said_digest(salt: str, head: str, about, text: str) -> str:
    """What a device signs for its words (surface/shared/talk.ts saidDigest, the same bytes; the examples both
    sides are tested against are tests/fixtures/site-said-vectors.json): the SHA-256, in hex, of the lead, the
    32 bytes of a salt only the device and the link can work out, then the message's head (said_head), `about`
    and the text, each as UTF-8 behind its length in 4 bytes, `about` behind one byte saying whether there is
    one. A message that signs its words carries the first 12 bytes of this as its `iv` (96 bits)."""
    h = head.encode("utf-8")
    a = b"" if about is None else about.encode("utf-8")
    t = text.encode("utf-8")
    return hashlib.sha256(b"heycain-said v1\n" + bytes.fromhex(salt) + len(h).to_bytes(4, "big") + h
                          + (b"\x00" if about is None else b"\x01")
                          + len(a).to_bytes(4, "big") + a + len(t).to_bytes(4, "big") + t).hexdigest()


def read(proof, now: datetime) -> Signed:
    """The link's answer for one copy, checked: shape, key against device id, signature, send time."""
    m = proof.get("message") if isinstance(proof, dict) else None
    said = proof.get("said") if isinstance(proof, dict) else None
    if not isinstance(m, dict) or set(m) != FIELDS or not isinstance(said, dict) \
            or m["v"] != 1 or isinstance(m["v"], bool) or m["purpose"] != "heycain-message" \
            or not all(isinstance(m[k], str) and m[k].isascii() for k in set(m) - {"v"}) \
            or not re.fullmatch(r"[0-9a-f]{16}", m["device"]) or not re.fullmatch(r"[0-9a-f]{32}", m["nonce"]) \
            or not isinstance(said.get("text"), str) or not said["text"].strip():
        raise NotHis("the signed message isn't one")
    raw = _b64(proof.get("key"))
    if hashlib.sha256(raw).hexdigest()[:16] != m["device"]:
        raise NotHis("the key isn't the device's that the message names")
    signed = json.dumps(m, sort_keys=True, separators=(",", ":")).encode()      # surface/shared/canonical.ts
    if not p256.verify(raw, signed, _b64(proof.get("sig"))):
        raise NotHis("its signature doesn't check out")
    try:
        at = datetime.fromisoformat(m["at"].replace("Z", "+00:00"))
        age = (now - at).total_seconds()
    except (ValueError, TypeError):
        raise NotHis("its send time doesn't read") from None
    if age > FRESH_S:
        raise NotHis("it took more than 5 minutes to get here")
    if age < -AHEAD_S:
        raise NotHis("that device's clock is ahead")
    # His words are bound to the signature through a field every message has, so every page, link and App takes
    # every other's message: a page that signs its words sets `iv` to the first 12 bytes of said_digest, under a
    # salt the link hands over. Words that hash to it are his very words. Anything else (a page that doesn't sign
    # them, a salt held back, words changed on the way) is not bound, and nothing may rest on it.
    salt, a = said.get("salt"), said.get("about")
    try:
        bound = isinstance(salt, str) and bool(re.fullmatch(r"[0-9a-f]{64}", salt)) and (a is None or isinstance(a, str)) \
            and bytes.fromhex(said_digest(salt, said_head(m), a, said["text"]))[:12] == _b64(m["iv"])
    except (UnicodeError, NotHis):
        bound = False
    label = proof.get("label") if isinstance(proof.get("label"), str) else ""
    # Words his device didn't sign are the link's claim: kept apart under that name, never in `text` or `about`.
    return Signed(m["device"], same_key(proof["key"]), m["nonce"], at.astimezone(timezone.utc),
                  said["text"] if bound else "", said.get("about") if bound else None,
                  label if re.fullmatch(r"[A-Za-z][A-Za-z ]{0,39}", label) else "a device", bound,
                  "" if bound else said["text"])


def same_key(key) -> str:
    """A key as its bytes say it, so the same key written another way in base64 is still the same key."""
    try:
        return base64.b64encode(_b64(key)).decode()
    except NotHis:
        return ""


def limits(change: dict) -> str:
    """Why this change is more than his site may ask for, or ""."""
    changes = change.get("changes") or []
    if len(changes) != 1:
        return ONLY
    c = changes[0]
    if c.get("calendar") != "gmail" or c.get("op") not in SITE_OPS or "," in str(c.get("dates", "")):
        return ONLY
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
    said = " ".join(str(mark.get("text") or "").split())[:200]
    claimed = " ".join(str(mark.get("claimed") or "").split())[:200]
    # `undo` is set by this App alone, on the line about an undo itself (controller._site_tell): there is nothing
    # left to undo then. Words the device didn't sign are never given as what he sent.
    return (f"From your site on {mark.get('label') or 'a device'} (ID {code(str(mark.get('device') or ''))}): "
            f"{what}" + (f" It was sent as: \"{said}\"." if said else
                         f" Your device didn't sign the words; they reached me as: \"{claimed}\"." if claimed else "")
            + ("" if mark.get("undo") else " If that wasn't you, say \"undo that\" here."))


RELOAD = ("Not done: his site's page didn't sign his words, and that device's page has signed them before. Tell "
          "him to reload his site and send it again. Nothing changed.")
NO_UNDO = ("Not undone: his site's page doesn't sign his words yet, so his site can't undo. He can say undo in "
           "Discord. Nothing changed.")
REMOVED = ("Not done: that device was removed from his site, so it needs his thumbs up again on a new message in "
           "his Discord DM. That message comes at most once a day for one device. Nothing changed.")
WAITING = ("Not done: that device isn't cleared to change his calendar from his site. A message in his Discord DM "
           "asks him for a thumbs up, once for each device; after it, what he asks from that device goes through. "
           "Nothing changed.")


class Devices:
    """This App's own list of the devices that may change his calendar from his site, in the ledger's meta:
    site_device:<id> = {"key", "state": "asked" | "listed" | "removed", "ask": the message asking, "text": its
    words, "at": when it was asked}. That a device's page has signed its words is kept apart (signs). "removed": the link said the device isn't added at his site. The row stays, so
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
        """On the list as the ledger has it. No gate rests on this alone: see listed and stands."""
        row = self._row(device)
        return row.get("state") == "listed" and (key is None or row.get("key") == same_key(key))

    def listed(self, device: str, key: str | None = None) -> bool:
        """On the list, with his thumbs up read from Discord just now (stands)."""
        return self.stands(device, key if key is not None else self._row(device).get("key"))

    def removed(self, device: str) -> None:
        """The link says this device isn't added at his site: it counts for nothing here until a new thumbs up."""
        row = self._row(device)
        if row.get("state") in ("asked", "listed"):
            with self.ledger.tx() as db:
                self.ledger.set_meta(f"site_device:{device}", json.dumps({**row, "state": "removed"}), db)
                self.ledger.event("site_device_removed", {"device": device}, db=db)

    def is_removed(self, device: str) -> bool:
        return self._row(device).get("state") == "removed"

    def signs(self, device: str, seen: bool = False) -> bool:
        """Whether a message with signed words has come from this device. `seen`: one just did, from a listed
        device, and it is written down. From then on that device's page is one that signs, so a message of its
        without signed words is no older page's: it is refused, never put on a card. The mark is a key of its
        own (site_signs:<device>) that nothing here ever takes away: not a thumbs up taken off, a new ask, a
        removal or a dropped row. Only a restore of the ledger from before it can lose it."""
        key = f"site_signs:{device}"
        if self.ledger.get_meta(key) is not None:
            return True
        if seen and self._row(device).get("state") == "listed":
            self.ledger.set_meta(key, self.ledger.now().isoformat())
            return True
        return False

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


def names(title: str, his: str, whole: bool = False) -> bool:
    """Whether what he typed names the event the change is for: a word of its title is among his words. `whole`
    (a new event, whose title is Cain's to write): every word of it is."""
    from .calendar_change import _FILLER, title_words
    mine, said = title_words(title) - _FILLER, title_words(his)
    return bool(mine) and mine <= said if whole else bool(mine & said)

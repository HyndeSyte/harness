"""One signed tap on his site, whatever it is on: checked here once, for every kind of thing he can answer there.

What his device signs is a tap of its own (surface/shared/tap.ts, the same bytes; tests/fixtures/site-taps.json has
examples for both sides): the kind and this App's own id of the thing, his answer, and a digest of the very strings this
App sent for it to be shown. It travels sealed inside an ordinary message; Cain's link opens that, posts its copy in his
DM and names the copy here. Nothing rests on the link's word or on any typed words. In this order:

1. the shape, the key against the device's id, the signature, and the send time (read);
2. the thing: its kind knows it, the strings are the ones he was shown, and the answer is one it offers. Anything else is
   "nothing", with no message to him and no read of Discord, so made-up taps can't fill his DM;
3. the device is added at the link now, and has his thumbs up, read from Discord now (site_words.Devices);
4. the tap's one-time id and its kind's own claim of the thing go into the ledger in one write, with the word it is
   settled with when that is known already. The same tap again, as any copy, gets that same word;
5. right before the kind writes anywhere, the device is asked for once more (the `stands` it is given).

A kind is registered in `kinds`. This file knows none.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Protocol

from . import p256, scrub, site_words
from .cain_relay import LinkError
from .discord_api import DiscordError

log = logging.getLogger("harness.site_taps")

FIELDS = frozenset({"v", "purpose", "device", "at", "nonce", "kind", "id", "answer", "shown"})
SHAPES = {"device": r"[0-9a-f]{16}", "at": r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", "nonce": r"[0-9a-f]{32}",
          "kind": r"[a-z]{1,16}", "id": r"[A-Za-z0-9_-]{1,64}", "answer": r"[a-z]{1,16}", "shown": r"[0-9a-f]{64}"}
FRESH, AHEAD = timedelta(minutes=5), timedelta(seconds=60)      # an older tap is refused; a device's clock may be ahead
KEEP = timedelta(days=2)                     # a tap's id, long after its 5 minutes
AGAIN, LATE = timedelta(seconds=30), timedelta(minutes=10)      # this App's own line to him: tried again; late

# The words a tap is settled with, the same list as the link's (tests/fixtures/site-tap-words.json, tested on both sides).
# `not`: nothing came of it, and it is settled only with words for him: without them, as with any other word, it isn't
# settled yet and the link asks again.
SETTLED = {"took": ("sending", "same", "done", "declined", "undone"), "not": ("refused", "nothing", "error")}
SAID = ("sending", "done", "undone")         # he hears of these from this App itself, whatever the link does

NOT_HIS = ("That tap wasn't taken: it didn't arrive the way your device signed it, or it took more than 5 minutes. You can "
           "tap again.")
NO_THING = "That tap wasn't taken: what your page showed isn't what is there now."
NOT_ADDED = "That tap wasn't taken: this device isn't added to your site now."
NOT_CLEARED = ("That tap wasn't taken: this device needs your thumbs up first. The message in your Discord DM that shows "
               "this device's ID asks for it.")
NOT_BACK = ("That tap wasn't taken: this device was taken off your site, so it needs your thumbs up on a new message in your "
            "Discord DM. That message comes with your first tap a day or more after it was taken off.")


@dataclass(frozen=True)
class Tap:
    device: str
    key: str                                 # its raw public key, base64
    nonce: str
    at: datetime
    kind: str
    id: str
    answer: str
    shown: str
    label: str                               # the link's word for the device, never proof


@dataclass(frozen=True)
class Offer:
    """What this App sent for a thing: the strings to be shown, in order, and the answers it takes."""
    strings: tuple[str, ...]
    answers: frozenset[str]


@dataclass(frozen=True)
class Word:
    """What came of a tap: a word of SETTLED, and a plain sentence for him."""
    word: str
    him: str = ""


class Kind(Protocol):
    def find(self, id: str) -> Offer | None:
        """The thing as this App holds it, or None. Reads the ledger only."""

    def claim(self, tap: Tap, db) -> Word | str:
        """In the write that keeps the tap's id: the thing is this tap's now, or a Word when it is settled at once. A
        str claims it: what this App tells him itself about it ("" for nothing). Nothing outside the ledger."""

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        """After a claim, once. `stands()` right before it writes anywhere: why the device no longer counts, or ""."""

    def found(self, tap: Tap) -> Word | None:
        """A tap claimed before a stop: what became of it, or None while that isn't known. Never acts."""


def digest(strings) -> str:
    """What a tap says of the strings shown: the SHA-256, in hex, of their list as canonical JSON (half of a broken
    character is written out, as a browser does)."""
    text = json.dumps(list(strings), ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(re.sub("[\ud800-\udfff]", lambda m: f"\\u{ord(m[0]):04x}", text).encode()).hexdigest()


def read(proof, now: datetime) -> Tap:
    """The link's answer for one copy, checked: shape, key against device id, signature, send time."""
    t = proof.get("tap") if isinstance(proof, dict) else None
    if not isinstance(t, dict) or set(t) != FIELDS or type(t["v"]) is not int or t["v"] != 1 or t["purpose"] != "heycain-tap" \
            or not all(isinstance(t[k], str) and re.fullmatch(shape, t[k], re.ASCII) for k, shape in SHAPES.items()):
        raise site_words.NotHis("it isn't a tap")
    raw = site_words._b64(proof.get("key"))
    if hashlib.sha256(raw).hexdigest()[:16] != t["device"]:
        raise site_words.NotHis("the key isn't the device's")
    signed = json.dumps(t, sort_keys=True, separators=(",", ":")).encode()             # surface/shared/canonical.ts
    if not p256.verify(raw, signed, site_words._b64(proof.get("sig"))):
        raise site_words.NotHis("the signature doesn't check out")
    try:
        at = datetime.strptime(t["at"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
    except ValueError:
        raise site_words.NotHis("its send time doesn't read") from None
    if not -AHEAD <= now - at <= FRESH:
        raise site_words.NotHis("its send time is over 5 minutes old, or ahead")
    label = proof.get("label")
    return Tap(t["device"], base64.b64encode(raw).decode(), t["nonce"], at, t["kind"], t["id"], t["answer"], t["shown"],
               label if isinstance(label, str) and re.fullmatch(r"[A-Za-z][A-Za-z ]{0,39}", label) else "a device")


class Taps:
    """In the ledger's meta: site_tap:<device>:<one-time id> = "<when> <JSON: word, him, the tap>", the word "claimed" until
    it is settled; site_tap_copy:<copy> = "<when> <device>:<one-time id>"; site_tap_line:<the same> is this App's own line
    until Discord took it. Everything here runs in the controller's own thread."""

    def __init__(self, ledger, devices: Callable[[], site_words.Devices], late: Callable[[bool], None] = lambda late: None):
        self.ledger, self.devices, self.late = ledger, devices, late
        self.kinds: dict[str, Kind] = {}
        self._wrote, self._read = 0, -1                      # lines written; how many when `tell` last found none left
        self._next, self._ill = datetime.min.replace(tzinfo=timezone.utc), None

    def handle(self, copy: str, proof_of: Callable[[str], dict | None]) -> Word | None:
        """The tap behind the link's copy: what came of it. None: that copy is no tap."""
        named = self.ledger.get_meta(f"site_tap_copy:{copy}")
        had = self._had(named.split(" ", 1)[1]) if named else None
        if had:
            return had
        try:
            proof = proof_of(copy)
        except LinkError:
            return Word("unread")
        if not isinstance(proof, dict) or "tap" not in proof:
            return None
        try:
            tap = read(proof, self.ledger.now())
        except site_words.NotHis as why:
            log.warning("a tap on his site wasn't taken: %s", why)
            return Word("refused", NOT_HIS)
        had = self._had(f"{tap.device}:{tap.nonce}")
        if had:
            return had
        kind = self.kinds.get(tap.kind)
        offer = kind.find(tap.id) if kind is not None else None
        if offer is None or tap.answer not in offer.answers or digest(offer.strings) != tap.shown:
            return Word("nothing", NO_THING)
        devices = self.devices()
        if proof.get("added") is not True:
            devices.removed(tap.device)
            return Word("refused", NOT_ADDED)
        try:
            if not devices.cleared(tap):
                return Word("refused", NOT_BACK if devices.is_removed(tap.device) else NOT_CLEARED)
        except DiscordError as e:
            log.warning("his thumbs up for a device couldn't be read (%s)", scrub.scrub(e.code))
            return Word("unread")
        return self._take(kind, tap, copy, lambda: self._stands(tap, copy, proof_of))

    def _take(self, kind: Kind, tap: Tap, copy: str, stands: Callable[[], str]) -> Word:
        name, now = f"{tap.device}:{tap.nonce}", self.ledger.now()
        with self.ledger.tx() as db:
            for table in ("site_tap:", "site_tap_copy:"):
                db.execute("DELETE FROM meta WHERE key>=? AND key<? AND value<? AND value NOT LIKE '%\"word\": \"claimed\"%'",
                           (table, table[:-1] + ";", (now - KEEP).isoformat()))
            got = kind.claim(tap, db)
            self.ledger.set_meta(f"site_tap_copy:{copy}", f"{now.isoformat()} {name}", db)
            self._keep(tap, got if isinstance(got, Word) else Word("claimed"), db)
            if isinstance(got, str) and got:
                text = site_words.told_text({"device": tap.device, "label": tap.label, "undo": True}, got)
                self.ledger.set_meta(f"site_tap_line:{name}", json.dumps({"text": text, "at": now.isoformat()}), db)
        if isinstance(got, Word):
            return got
        self._wrote += 1
        try:
            got = kind.act(tap, stands)
        except Exception as e:                               # noqa: BLE001: it may have written: only `found` can say
            log.error("a tap on his site (%s) stopped on the way: %s", tap.kind, type(e).__name__)
            return Word("unread")
        self.settle(tap, got)
        return got

    def _keep(self, tap: Tap, got: Word, db) -> None:
        if got.word != "claimed" and got.word not in SETTLED["took"] and not (got.word in SETTLED["not"] and got.him):
            raise ValueError(f"no word a tap is settled with: {got.word!r}")
        kept = {"word": got.word, "him": got.him, "tap": {**vars(tap), "at": tap.at.isoformat()}}
        self.ledger.set_meta(f"site_tap:{tap.device}:{tap.nonce}", f"{self.ledger.now().isoformat()} {json.dumps(kept)}", db)
        log.info("a tap on his site (%s): %s", tap.kind, got.word)

    def settle(self, tap: Tap, got: Word) -> None:
        """What came of a claimed tap. When nothing did, this App's own line about it goes too."""
        with self.ledger.tx() as db:
            self._keep(tap, got, db)
            if got.word not in SAID:
                db.execute("DELETE FROM meta WHERE key=?", (f"site_tap_line:{tap.device}:{tap.nonce}",))

    def _had(self, name: str) -> Word | None:
        """What a tap taken before was told; one claimed before a stop is asked for at its kind, and never done again."""
        row = self.ledger.get_meta(f"site_tap:{name}")
        if row is None:
            return None
        kept = json.loads(row.split(" ", 1)[1])
        if kept["word"] != "claimed":
            return Word(kept["word"], kept["him"])
        tap = Tap(**{**kept["tap"], "at": datetime.fromisoformat(kept["tap"]["at"])})
        kind = self.kinds.get(tap.kind)
        got = kind.found(tap) if kind is not None else None
        if got is None:
            return Word("unread")
        self.settle(tap, got)
        return got

    def _stands(self, tap: Tap, copy: str, proof_of: Callable[[str], dict | None]) -> str:
        unsure = "I couldn't check that the device it came from is still added to your site"
        try:
            proof = proof_of(copy)
            t = proof.get("tap") if isinstance(proof, dict) else None
            if not isinstance(t, dict) or t.get("device") != tap.device:
                return unsure
            devices = self.devices()
            if proof.get("added") is not True:
                devices.removed(tap.device)
            elif devices.stands(tap.device, tap.key):
                return ""
            return "the device it came from no longer counts"
        except LinkError:
            return unsure
        except DiscordError:
            return "I couldn't read your thumbs up for that device in Discord"

    def tell(self, send: Callable[[str], object]) -> None:
        """Each turn: this App's own lines about taps, with its own token. A line goes once its tap is settled as done,
        and stays until Discord took it; `late` hears while any has waited LATE."""
        wrote, now, left = self._wrote, self.ledger.now(), []
        if wrote == self._read or now < self._next:
            return
        for key, value in self.ledger.db.execute(
                "SELECT key, value FROM meta WHERE key>='site_tap_line:' AND key<'site_tap_line;' ORDER BY key").fetchall():
            kept, had = json.loads(value), self._had(key.split(":", 1)[1])
            if had and had.word not in SAID and had.word != "unread":
                continue                                     # settled just now with nothing done: its line went with that
            try:
                if (had is None or had.word in SAID) and now >= self._next:
                    send(kept["text"])
                    with self.ledger.tx() as db:
                        db.execute("DELETE FROM meta WHERE key=?", (key,))
                    continue
            except DiscordError as e:
                self._next = now + AGAIN
                log.warning("the line about a tap on his site isn't out yet (%s): tried again", scrub.scrub(e.code))
            left.append(now - datetime.fromisoformat(kept["at"]) >= LATE)
        self._read = -1 if left else wrote
        if any(left) != self._ill:
            self.late(any(left))
            self._ill = any(left)

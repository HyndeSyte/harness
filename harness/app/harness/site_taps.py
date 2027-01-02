"""One signed tap on his site, checked here once for every kind of thing he can answer there.

His device signs a tap of its own (surface/shared/tap.ts): the kind and this App's own id of the thing, his answer, and a
digest of the very strings this App sent for it. It comes sealed inside an ordinary message; Cain's link posts its copy in
his DM and names the copy here. Nothing rests on the link's word or on typed words. In this order:

1. shape, key against device id, signature, send time (read);
2. the thing: its kind knows it, the strings are the ones shown, the answer is one it offers. Else "nothing", with no
   message to him and no read of Discord, so made-up taps can't fill his DM;
3. the device is added at the link now, and has his thumbs up, read from Discord now (site_words.Devices);
4. the tap's one-time id and its kind's claim of the thing are one write. The same tap again gets the same word;
5. right before the kind writes anywhere, the device is asked for once more (`stands`).

A kind registers in `kinds`; this file knows none.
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
AGAIN, LATE = timedelta(seconds=30), timedelta(minutes=10)      # tried again (this App's own line, `found`); a line is late
GONE, EVER = timedelta(days=1), datetime.min.replace(tzinfo=timezone.utc)       # a claimed tap whose kind is gone; long ago

# The words a tap is settled with, the link's list too (tests/fixtures/site-tap-words.json). `not`: nothing came of it,
# settled only with words for him. Anything else isn't settled yet, and the link asks again.
SETTLED = {"took": ("sending", "same", "done", "declined", "undone"), "not": ("refused", "nothing", "error")}
SAID = ("sending", "done", "undone")         # he hears of these from this App itself

NOT_HIS = "That tap wasn't taken: it didn't arrive the way your device signed it. You can tap again."
NOT_NOW = ("That tap wasn't taken: it took more than 5 minutes to arrive, or the clock of the device it came from is wrong. "
           "You can tap again.")
NO_THING = "That tap wasn't taken: what your page showed isn't what is there now."
NOT_ADDED = "That tap wasn't taken: this device isn't added to your site now."
NOT_CLEARED = ("That tap wasn't taken: this device needs your thumbs up first. The message in your Discord DM that shows "
               "this device's ID asks for it.")
REMOVED = "That tap wasn't taken: you removed this device in Discord. My message there says how to have it back."
NOT_ASKED = ("That tap wasn't taken: this device needs your thumbs up first, on a message in your Discord DM that can't be "
             "sent yet. The first tap on this device in {wait} or later brings that message.")
TOO_OLD = ("That tap may have been taken: it is more than two days old, and what became of it isn't kept any more. Your "
           "calendar shows how it is now.")
NOT_KNOWN = ("That tap may have been taken: Harness stopped on the way and can't find out any more. Your calendar shows how "
             "it is now.")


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
        """The thing as this App holds it, or None. Reads the ledger only.
        - The strings hold all he sees of it, what each answer says included, and all that acting on it rests on.
        - Two things he could mix up never have the same strings."""

    def claim(self, tap: Tap, db) -> Word | str:
        """In the write that keeps the tap's id, and nothing outside the ledger. A Word settles it at once; a str claims
        the thing: what this App tells him itself about it, or "".
        - From this write on, another tap on the thing and his Discord card for it both lose."""

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        """After a claim, once.
        - `stands()` right before it writes anywhere: why the device no longer counts, or "".
        - Ending in a word of "not", it gives up its claim of the thing first, so he can tap it again.
        - "same" and "declined" say that nothing was written: never after a claim that gave a line (`settle` refuses it)."""

    # A kind whose taps "undo that" in Discord gives a button for says so with `by_words`: only then does this App's own line
    # offer it. An Undo has nothing left to undo, and an answer to an invitation isn't undone that way.

    # A kind may also have `came(tap)`: what came of a thing already answered, whichever tap or button did it, or None
    # while it is open. Reads the ledger only. Asked before a tap's age and before `find`, for a device that counts.

    def found(self, tap: Tap) -> Word | None:
        """A tap claimed before a stop: what became of it, or None while that isn't known. Never acts.
        - None ends: within a day at most it says "error" with what he can do. Its words keep to the rules of `act`.
        - Asked at most every AGAIN for one tap. When it raises, or `find` or `claim` does, nothing is written: "unread"."""


def _in(wait: timedelta) -> str:
    """A wait in words, never shorter than it is."""
    minutes = max(1, -(-wait // timedelta(minutes=1)))
    n, unit = (minutes, "minute") if minutes < 90 else (-(-minutes // 60), "hour")
    return f"{n} {unit}{'' if n == 1 else 's'}"


def digest(strings) -> str:
    """The SHA-256, in hex, of the strings' list as canonical JSON; half of a character is escaped, as browsers do."""
    text = json.dumps(list(strings), ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(re.sub("[\ud800-\udfff]", lambda m: f"\\u{ord(m[0]):04x}", text).encode()).hexdigest()


def read(proof) -> Tap:
    """The link's answer for one copy, checked: shape, key against device id, signature. Not its age: see `handle`."""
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
    label = proof.get("label")
    return Tap(t["device"], base64.b64encode(raw).decode(), t["nonce"], at, t["kind"], t["id"], t["answer"], t["shown"],
               label if isinstance(label, str) and re.fullmatch(r"[A-Za-z][A-Za-z ]{0,39}", label) else "a device")


class Taps:
    """In the ledger's meta: site_tap:<device>:<one-time id> = "<when> <JSON: word, him, the tap>", the word "claimed" until
    it is settled; site_tap_copy:<copy> = "<when> <device>:<one-time id>"; site_tap_line:<the same> is this App's own line
    until Discord took it. Everything here runs in the controller's own thread."""

    def __init__(self, ledger, devices: Callable[[], site_words.Devices], late: Callable[..., None] = lambda late, link=False: None):
        self.ledger, self.devices, self.late = ledger, devices, late
        self.kinds: dict[str, Kind] = {}
        self._wrote, self._read = 0, -1                      # lines written; how many when `tell` last found none left
        self._next, self._ill, self._deaf = EVER, None, None # `_deaf`: since when Cain's link can't be asked
        self._asked, self._sent = {}, set()                  # when `found` was last asked, by tap; the lines Discord took

    def handle(self, copy: str, proof_of: Callable[[str], dict | None], since: datetime | None = None) -> Word | None:
        """The tap behind the link's copy: what came of it. None: no tap that could be read."""
        try:
            return self._handle(copy, proof_of, since)
        except Exception as e:                               # noqa: BLE001: a kind's fault settles nothing
            log.error("a tap on his site couldn't be looked at: %s", type(e).__name__)
            return Word("unread")

    def knows(self, copy: str) -> bool:
        """Whether this copy is of a tap looked at before, however far back in his DM."""
        return self.ledger.get_meta(f"site_tap_copy:{copy}") is not None

    def _handle(self, copy: str, proof_of: Callable[[str], dict | None], since: datetime | None) -> Word | None:
        named = self.ledger.get_meta(f"site_tap_copy:{copy}")
        had = self._now(named.split(" ", 1)[1]) if named else None
        if had:
            return had
        try:
            proof = proof_of(copy)
        except LinkError as e:
            log.warning("Cain's link couldn't be asked about a message in his DM (%s)", scrub.scrub(e.code))
            self._deaf = self._deaf or self.ledger.now()
            if self.ledger.now() - self._deaf >= LATE:
                self.late(True, link=True)
            return Word("unread")
        self._deaf = None
        self.late(False, link=True)
        if not isinstance(proof, dict) or "tap" not in proof:
            return None
        try:
            tap = read(proof)
        except site_words.NotHis as why:
            log.warning("a tap on his site wasn't taken: %s", why)
            return Word("refused", NOT_HIS)
        had = self._now(f"{tap.device}:{tap.nonce}")         # before its age: one taken is never told it wasn't
        if had:
            return had
        kind = self.kinds.get(tap.kind)
        try:                                                 # and what came of the thing itself: age and a second use
            came = kind.came(tap) if hasattr(kind, "came") else None                        # stop only a first write
            if came and not (proof.get("added") is True and self.devices().stands(tap.device, tap.key)):
                came = None
        except DiscordError as e:
            log.warning("his thumbs up for a device couldn't be read (%s)", scrub.scrub(e.code))
            return Word("unread")
        if came:
            return self._no(tap, copy, came)
        age = (since or self.ledger.now()) - tap.at          # one that had to wait here came in time (Controller._waits)
        if not -AHEAD <= age <= FRESH:
            log.warning("a tap on his site wasn't taken: its send time is over 5 minutes old, or ahead")
            return Word("error", TOO_OLD) if age >= KEEP - AHEAD else self._no(tap, copy, Word("refused", NOT_NOW))
        offer = kind.find(tap.id) if kind is not None else None
        if offer is None or tap.answer not in offer.answers or digest(offer.strings) != tap.shown:
            return self._no(tap, copy, Word("nothing", NO_THING))
        devices = self.devices()
        if proof.get("added") is not True:
            devices.removed(tap.device)
            return self._no(tap, copy, Word("refused", NOT_ADDED))
        try:
            if devices.is_off(tap.device):
                return self._no(tap, copy, Word("refused", REMOVED))
            if not devices.cleared(tap, self._changes(tap)):
                wait = devices.no_ask(tap)
                return self._no(tap, copy, Word("refused", NOT_CLEARED if wait is None else NOT_ASKED.format(wait=_in(wait))))
        except DiscordError as e:
            log.warning("his thumbs up for a device couldn't be read (%s)", scrub.scrub(e.code))
            return Word("unread")
        return self._take(kind, tap, copy, lambda: self._stands(tap, copy, proof_of))

    def _now(self, name: str) -> Word | None:
        """What a tap taken before was told; one told "sending" hears what came of it since, when its kind can say."""
        had = self._had(name)
        if had is None or had.word != "sending":
            return had
        kept = json.loads(self.ledger.get_meta(f"site_tap:{name}").split(" ", 1)[1])["tap"]
        kind, tap = self.kinds.get(kept["kind"]), Tap(**{**kept, "at": datetime.fromisoformat(kept["at"])})
        return (kind.came(tap) if hasattr(kind, "came") else None) or (kind.idle(tap) if hasattr(kind, "idle") else None) or had

    def _no(self, tap: Tap, copy: str, got: Word) -> Word:
        """Not taken, and kept under its one-time id: the same tap can't be taken later, after he was told it wasn't."""
        with self.ledger.tx() as db:
            self._first(tap, copy, got, db)
        return got

    def _first(self, tap: Tap, copy: str, got: Word, db) -> None:
        """Keeps a tap and its copy, and forgets the old ones."""
        now = self.ledger.now()
        db.execute("DELETE FROM meta WHERE key>='site_tap:' AND key<'site_tap;' AND value<? AND value NOT LIKE "
                   "'%\"word\": \"claimed\"%'", ((now - KEEP).isoformat(),))
        db.execute("DELETE FROM meta WHERE key>='site_tap_copy:' AND key<'site_tap_copy;' AND NOT EXISTS (SELECT 1 FROM "
                   "meta t WHERE t.key='site_tap:'||substr(meta.value, instr(meta.value, ' ')+1))")
        self.ledger.set_meta(f"site_tap_copy:{copy}", f"{now.isoformat()} {tap.device}:{tap.nonce}", db)
        self._keep(tap, got, db)

    def _take(self, kind: Kind, tap: Tap, copy: str, stands: Callable[[], str]) -> Word:
        name, now = f"{tap.device}:{tap.nonce}", self.ledger.now()
        with self.ledger.tx() as db:
            got = kind.claim(tap, db)
            self._first(tap, copy, got if isinstance(got, Word) else Word("claimed"), db)
            if isinstance(got, str) and got:
                text = site_words.told_text({"device": tap.device, "label": tap.label,
                                             "undo": not getattr(kind, "by_words", False)}, got)
                self.ledger.set_meta(f"site_tap_line:{name}", json.dumps({"text": text, "at": now.isoformat()}), db)
        if isinstance(got, Word):
            return got
        self._wrote += 1
        try:
            got = kind.act(tap, stands)
            self.settle(tap, got)
        except Exception as e:                               # noqa: BLE001: it may have written: only `found` can say
            log.error("a tap on his site (%s) stopped on the way: %s", tap.kind, type(e).__name__)
            return Word("unread")
        return got

    def _keep(self, tap: Tap, got: Word, db) -> None:
        if got.word != "claimed" and got.word not in SETTLED["took"] and not (got.word in SETTLED["not"] and got.him):
            raise ValueError(f"no word a tap is settled with: {got.word!r}")
        kept = {"word": got.word, "him": got.him, "tap": {**vars(tap), "at": tap.at.isoformat()}}
        self.ledger.set_meta(f"site_tap:{tap.device}:{tap.nonce}", f"{self.ledger.now().isoformat()} {json.dumps(kept)}", db)
        log.info("a tap on his site (%s): %s", tap.kind, got.word)

    def settle(self, tap: Tap, got: Word) -> None:
        """What came of a claimed tap. When nothing did, this App's own line about it goes too."""
        if got.word in SETTLED["took"] and got.word not in SAID \
                and self.ledger.get_meta(f"site_tap_line:{tap.device}:{tap.nonce}") is not None:
            raise ValueError(f"{got.word!r} says nothing was written, and its claim gave a line")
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
        tap, now = Tap(**{**kept["tap"], "at": datetime.fromisoformat(kept["tap"]["at"])}), self.ledger.now()
        if timedelta(0) <= now - self._asked.get(name, EVER) < AGAIN:
            return Word("unread")
        self._asked[name] = now
        kind = self.kinds.get(tap.kind)
        got = kind.found(tap) if kind is not None else Word("error", NOT_KNOWN) if now - tap.at >= GONE else None
        if got is None:
            return Word("unread")
        try:
            self.settle(tap, got)
        except ValueError as e:                              # the kind's fault: not settled, and not another part's trouble
            log.error("a tap on his site (%s) can't be settled: %s", tap.kind, e)
            return Word("unread")
        del self._asked[name]
        return got

    def _changes(self, tap: Tap) -> bool:
        """Whether his thumbs up has to name changes to his calendar: always, unless the kind says it makes none."""
        return not getattr(self.kinds.get(tap.kind), "only_answers", False)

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
            elif devices.stands(tap.device, tap.key, self._changes(tap)):
                return ""
            return "the device it came from no longer counts"
        except LinkError:
            return unsure
        except DiscordError:
            return "I couldn't read your thumbs up for that device in Discord"

    def tell(self, send: Callable[..., object], button: Callable[[str], object] | None = None) -> None:
        """Each turn: this App's own lines, once their taps are settled, each kept until Discord took it. `late` hears
        whether any has waited LATE. `button`: what goes under the line of this device (site_guard.Guard.button)."""
        wrote, now, left = self._wrote, self.ledger.now(), []
        if wrote == self._read or now < self._next:
            return
        for key, value in self.ledger.db.execute(
                "SELECT key, value FROM meta WHERE key>='site_tap_line:' AND key<'site_tap_line;' ORDER BY key").fetchall():
            at = EVER                                        # one that can't be read counts as late
            try:
                kept = json.loads(value)
                at, had = datetime.fromisoformat(kept["at"]), self._had(key.split(":", 1)[1])
                if had and had.word not in SAID and had.word != "unread":
                    continue                                 # settled just now with nothing done: its line went with that
                if (had is None or had.word in SAID) and now >= self._next:
                    if key not in self._sent:
                        send(kept["text"], *([button(key.split(":")[1])] if button else []))
                        self._sent.add(key)
                    with self.ledger.tx() as db:
                        db.execute("DELETE FROM meta WHERE key=?", (key,))
                    self._sent.discard(key)
                    continue
            except DiscordError as e:
                self._next = now + AGAIN
                log.warning("the line about a tap on his site isn't out yet (%s): tried again", scrub.scrub(e.code))
            except Exception as e:                           # noqa: BLE001: this one stays; the others go on
                log.error("the line about a tap on his site can't go out: %s", type(e).__name__)
            left.append(now - at >= LATE)
        if any(left) != self._ill:
            self.late(any(left))
            self._ill = any(left)
        self._read = -1 if left else wrote

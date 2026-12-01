"""The words that pick which of his Gmail events go on Family (family_copy.py), kept as data.

Three lists, each of whole words or short phrases, matched in a title case-insensitively and
only as whole tokens: a title is split into runs of letters and digits, and a word or phrase
matches only a run of whole tokens ("PT" never matches "PTO", "script" or "Apt"; "trip" never
matches "tripod"):

  * appointment: a timed event with one of these goes on as "Name - appointment".
  * busy: a timed event with one of these goes on as "Name busy".
  * all_day: an all-day event goes on (as "Name away") only with one of these.

An all-day title with one of the fixed NEGATIVE words (planning, budget, party) is never a day
away, whatever else it says: "PTO planning", "Holiday party" and "Trip budget" aren't time away.
They never touch appointment or busy words: "Dentist call" and "Meeting with the doctor" are
appointments (round 2 of review).

Cain keeps them in his record and sends the whole set here when it changes (handover.py
/copy_words), like the place book: a later tweak is a data change, not a build. A send is
checked strictly before it's queued (no word under 3 characters but PT and OOO, no wildcards,
at most 50 words a list), and one that doesn't pass is refused and changes nothing, so the last
good set stays. Until one arrives, the defaults below are the set. A stored set that can't be
read never falls back to the defaults: the last good copy kept beside it is used, and that's
reported; with neither readable no new copy is made until a good set arrives.

Any change to the set (or the first run) means a list card before any new copy is written
(family_copy.py), so each set has a short digest.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
from dataclasses import dataclass

from .ledger import Ledger

log = logging.getLogger("harness.copy_words")

META = "family_copy_words"
GOOD = "family_copy_words_good"     # the last set that was read back whole, kept beside it
KINDS = ("appointment", "busy", "all_day")
MAX_WORDS = 50                 # per list
MAX_WORD = 40                  # characters per word or phrase
MIN_WORD = 3                   # characters, but for SHORT
SHORT = frozenset({"pt", "ooo"})
_WORD = re.compile(r"[^\W_]+(?:[ '&-][^\W_]+){0,4}")
_TOKEN = re.compile(r"[^\W_]+")
_WILD = re.compile(r"[*?%]")
# Never a day away, whatever else an all-day title says (round 1 of review, 0.25.0). Only for the all-day
# words: round 2 took meeting, review, sync and call out, and an appointment word is never undone by these.
NEGATIVE = ("planning", "budget", "party")
UNREADABLE = ("Copies from Gmail: the stored word lists couldn't be read, so the last good set is in use. "
              "Send the lists again to fix it.")
NONE_READABLE = ("Copies from Gmail: the stored word lists couldn't be read and no good copy is kept, so no "
                 "new copies go on until the lists are sent again.")

DEFAULTS = {
    # The job's list (Nov 30), then the medical words the first picker already knew, so no copy
    # it made is lost for want of a word. Nothing under 3 characters but PT ("dr" went in review).
    "appointment": ["therapy", "therapist", "telehealth", "doctor", "dentist", "PT", "appointment",
                    "appt", "consult", "consultation", "dental", "orthodontist", "physical therapy",
                    "physio", "clinic", "hospital", "surgery", "cardiology", "dermatology",
                    "orthopedic", "orthopedics", "pediatrician", "optometrist", "eye exam", "counseling",
                    "counselor", "psychiatrist", "checkup", "check-up"],
    "busy": ["haircut", "barber", "vet", "veterinarian", "coffee", "computer lab", "massage"],
    "all_day": ["PTO", "vacation", "holiday", "out of office", "OOO", "travel", "trip"],
}


def tokens(text: str) -> tuple[str, ...]:
    """A title's whole tokens, case-folded: runs of letters and digits."""
    return tuple(_TOKEN.findall((text or "").casefold()))


@dataclass(frozen=True)
class Matcher:
    phrases: frozenset          # of token tuples

    def search(self, title: str) -> bool:
        have = tokens(title)
        for p in self.phrases:
            n = len(p)
            if any(have[i:i + n] == p for i in range(len(have) - n + 1)):
                return True
        return False


@dataclass(frozen=True)
class Words:
    lists: dict
    digest: str
    appointment: Matcher | None
    busy: Matcher | None
    all_day: Matcher | None
    problem: str = ""           # set when the stored set couldn't be read and a kept copy is in use


NEGATIVES = Matcher(frozenset((w,) for w in NEGATIVE))


def _pattern(words: list[str]) -> Matcher | None:
    phrases = frozenset(t for t in (tokens(w) for w in words) if t)
    return Matcher(phrases) if phrases else None


def digest(lists: dict) -> str:
    """The same set, however it's ordered or cased, has the same digest."""
    norm = {k: sorted({" ".join(w.casefold().split()) for w in lists.get(k, [])}) for k in KINDS}
    return hashlib.sha256(json.dumps(norm, sort_keys=True).encode()).hexdigest()[:16]


def compile_words(lists: dict, problem: str = "") -> Words:
    return Words(lists, digest(lists), *(_pattern(lists.get(k, [])) for k in KINDS), problem=problem)


def validate(body) -> tuple[dict | None, str]:
    """The lists, cleaned, or None and a fixed reason (never an echo of what was sent)."""
    if not isinstance(body, dict) or set(body) - set(KINDS) - {"said_on"} or not set(KINDS) <= set(body):
        return None, "send exactly the lists appointment, busy and all_day"
    out = {}
    for kind in KINDS:
        words = body[kind]
        if not isinstance(words, list) or len(words) > MAX_WORDS:
            return None, f"{kind} must be a list of at most {MAX_WORDS} words"
        clean = []
        for w in words:
            if not isinstance(w, str):
                return None, f"{kind} holds something that isn't a word"
            w = " ".join(w.split())
            if _WILD.search(w):
                return None, f"{kind} holds a wildcard; send whole words only"
            if not w or len(w) > MAX_WORD or not _WORD.fullmatch(w):
                return None, f"{kind} holds something that isn't a plain word or short phrase"
            if len(w) < MIN_WORD and w.casefold() not in SHORT:
                return None, f"{kind} holds a word under {MIN_WORD} characters (only PT and OOO may be)"
            if w.casefold() not in {c.casefold() for c in clean}:
                clean.append(w)
        out[kind] = clean
    if not out["appointment"] or not out["all_day"]:
        # A send replaces the set: an empty list is likelier a bad read of his record than his word.
        return None, "the appointment and all_day lists can't be empty; nothing changed"
    return out, ""


def _read(raw: str | None) -> dict | None:
    if not raw:
        return None
    try:
        lists, _ = validate(json.loads(raw))
    except ValueError:
        return None
    return lists


def load(ledger: Ledger) -> Words | None:
    """The stored set; the defaults only when none was ever stored. A stored set that can't be read
    is the last good copy, with `problem` saying so, or None (no new copies) when that can't be read
    either. Never the defaults in its place."""
    raw = ledger.get_meta(META)
    if not raw:
        return compile_words(DEFAULTS)
    lists = _read(raw)
    if lists is not None:
        return compile_words(lists)
    good = _read(ledger.get_meta(GOOD))
    if good is not None:
        log.warning("the stored copy words couldn't be read; using the last good set")
        return compile_words(good, UNREADABLE)
    log.warning("the stored copy words couldn't be read and no good copy is kept")
    return None


def store(ledger: Ledger, lists: dict) -> bool:
    """A checked set from Cain. Whether it differs from the one in use."""
    before = load(ledger)
    text = json.dumps(lists, sort_keys=True)
    with ledger.tx() as db:
        ledger.set_meta(META, text, db)
        ledger.set_meta(GOOD, text, db)
    return before is None or bool(before.problem) or digest(lists) != before.digest

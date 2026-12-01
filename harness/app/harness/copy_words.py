"""The words that pick which of his Gmail events go on Family (family_copy.py), kept as data.

Three lists, each of whole words or short phrases, matched in a title case-insensitively and
only as whole words ("PT" never matches "Apt"):

  * appointment: a timed event with one of these goes on as "Name - appointment".
  * busy: a timed event with one of these goes on as "Name busy".
  * all_day: an all-day event goes on (as "Name away") only with one of these.

Cain keeps them in his record and sends the whole set here when it changes (handover.py
/copy_words), like the place book: a later tweak is a data change, not a build. A send is
checked strictly before it's queued, and one that doesn't pass is refused and changes nothing,
so the last good set stays. Until one arrives, the defaults below are the set. A stored set that
can't be read is the defaults again, and the log says so.

Any change to the set (or the first run) means a list card before anything is written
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
KINDS = ("appointment", "busy", "all_day")
MAX_WORDS = 60                 # per list
MAX_WORD = 40                  # characters per word or phrase
_WORD = re.compile(r"[^\W_]+(?:[ '&-][^\W_]+){0,4}")

DEFAULTS = {
    # The job's list (Nov 30), then the medical words the first picker already knew, so no copy
    # it made is lost for want of a word.
    "appointment": ["therapy", "therapist", "telehealth", "doctor", "dentist", "PT", "appointment",
                    "appt", "consult", "consultation", "dr", "dental", "orthodontist", "physical therapy",
                    "physio", "clinic", "hospital", "surgery", "cardiology", "dermatology",
                    "orthopedic", "orthopedics", "pediatrician", "optometrist", "eye exam", "counseling",
                    "counselor", "psychiatrist", "checkup", "check-up"],
    "busy": ["haircut", "barber", "vet", "veterinarian", "coffee", "computer lab", "massage"],
    "all_day": ["PTO", "vacation", "holiday", "out of office", "OOO", "travel", "trip"],
}


@dataclass(frozen=True)
class Words:
    lists: dict
    digest: str
    appointment: re.Pattern | None
    busy: re.Pattern | None
    all_day: re.Pattern | None


def _pattern(words: list[str]) -> re.Pattern | None:
    if not words:
        return None
    alts = sorted({r"\s+".join(re.escape(p) for p in w.split()) for w in words}, key=len, reverse=True)
    return re.compile(r"(?<![^\W_])(?:" + "|".join(alts) + r")(?![^\W_])", re.I)


def digest(lists: dict) -> str:
    """The same set, however it's ordered or cased, has the same digest."""
    norm = {k: sorted({" ".join(w.casefold().split()) for w in lists.get(k, [])}) for k in KINDS}
    return hashlib.sha256(json.dumps(norm, sort_keys=True).encode()).hexdigest()[:16]


def compile_words(lists: dict) -> Words:
    return Words(lists, digest(lists), *(_pattern(lists.get(k, [])) for k in KINDS))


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
            if not w or len(w) > MAX_WORD or not _WORD.fullmatch(w):
                return None, f"{kind} holds something that isn't a plain word or short phrase"
            if w.casefold() not in {c.casefold() for c in clean}:
                clean.append(w)
        out[kind] = clean
    if not out["appointment"] or not out["all_day"]:
        # A send replaces the set: an empty list is likelier a bad read of his record than his word.
        return None, "the appointment and all_day lists can't be empty; nothing changed"
    return out, ""


def load(ledger: Ledger) -> Words:
    """The last good set, or the defaults."""
    raw = ledger.get_meta(META)
    if raw:
        try:
            lists, why = validate(json.loads(raw))
            if lists is not None:
                return compile_words(lists)
        except ValueError:
            pass
        log.warning("the stored copy words couldn't be read; using the defaults")
    return compile_words(DEFAULTS)


def store(ledger: Ledger, lists: dict) -> bool:
    """A checked set from Cain. Whether it differs from the one in use."""
    before = load(ledger).digest
    with ledger.tx() as db:
        ledger.set_meta(META, json.dumps(lists, sort_keys=True), db)
    return digest(lists) != before

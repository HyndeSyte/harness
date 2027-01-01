"""How many minutes before an event his own calendar alerts him, for the reminders on his phone.

Google shows a person's reminder settings to that person only, never to the App's own account. So a script in his Google
account reads them as him and leaves its answer on his Gmail calendar, in one private entry on Jan 1, 2001 (the record's
Minutes.gs says how it is written): his usual pop-up, and each timed event of the next 14 days that has another or none.
The App reads that entry with the rest of the calendar; nothing here asks Google anything.

Nothing is guessed. No answer, one of another version, one that can't be read whole, or one over TRUST old: no event has
minutes. An event changed after the script last looked, or past the days it looked at, has none until it looks again: until
then Cain's link goes by the last it had for it, else by his usual ones, which site_days.py sends beside the days.
Only its alert changed, or his usual one, is no change of the event to Google (`updated` stays): it keeps its old minutes
until the script looks again, 15 minutes at most while the script runs, TRUST if it is down. None for an event that began
before the script looked: it may not have been in the answer, and its reminder is past.

The entry is no event of his. Whatever reads his calendar leaves it out by its id (`its_own`): the sync, the reads between
two days, the feed. So nothing shows, copies or counts it, wherever he moves it.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

ENTRY = "cainreminderminutes"
VERSION = "1"
TRUST = timedelta(hours=2)               # the script says it again every 30 minutes with nothing new, so an hour's pause fits
AHEAD = timedelta(minutes=5)             # a clock may be this far ahead
MOST = 28 * 24 * 60                      # Google's most: four weeks
UNKNOWN = "?"
_OWN = re.compile(r"([A-Za-z0-9_-]+(?:@\d{8}(?:T\d{6}Z)?)?)=(none|\?|\d{1,5})")
_PARTS = re.compile(r"[0-9]{1,3}")


@dataclass(frozen=True)
class Answer:
    made: datetime                       # an event changed after this isn't covered
    until: datetime                      # nor one that starts at or after this
    usual: int | None                    # None: no reminder
    own: dict[str, int | None | str]     # by event id, or series id @ the time that day was first set for


def its_own(name: object) -> bool:
    """Whether an event's id, its series' id or its uid is the script's entry's."""
    return str(name or "").partition("@")[0] == ENTRY


def _time(text: object) -> datetime:
    t = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError("no offset")
    return t.astimezone(timezone.utc)


def _minutes(text: str) -> int | None | str:
    if text in ("none", UNKNOWN):
        return None if text == "none" else UNKNOWN
    n = int(text)
    if not 0 <= n <= MOST:
        raise ValueError("minutes")
    return n


def _said(raw: str) -> dict:
    """What the script left in its entry; empty when it left nothing, or he took the entry off."""
    e = json.loads(raw)
    said = (e.get("extendedProperties") or {}).get("private") or {}
    return said if e.get("status") != "cancelled" and isinstance(said, dict) else {}


def asked_for(raw: str | None) -> bool:
    """Whether the script is meant to answer: its entry is there and holds something."""
    try:
        return bool(raw) and bool(_said(raw))
    except (ValueError, AttributeError):
        return True


def read(raw: str | None, now: datetime) -> Answer | None:
    """The script's answer, from its entry as Google gave it; None when there is none to trust."""
    try:
        said = _said(raw) if raw else {}
        if said.get("v") != VERSION:
            return None
        made, until, usual = _time(said["made"]), _time(said["until"]), _minutes(said["usual"])
        if usual == UNKNOWN or not -AHEAD <= now - made <= TRUST:
            return None
        own: dict[str, int | None | str] = {}
        if not _PARTS.fullmatch(said["parts"]):
            return None
        for i in range(int(said["parts"])):
            for item in said[f"own{i}"].split(" "):
                name, minutes = _OWN.fullmatch(item).groups()
                if name in own:
                    return None
                own[name] = _minutes(minutes)
        return Answer(made, until, usual, own)
    except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
        return None


def of(answer: Answer, raw: str | None, inst: str, start: datetime) -> int | None | str:
    """The minutes for one event on his Gmail calendar: a number, None for no reminder, or UNKNOWN. `raw`: the event as
    Google gave it, or its series; `inst`: for a day of a series, the time that day was first set for (Src.inst)."""
    try:
        e = json.loads(raw)
        if _time(e["updated"]) > answer.made or not answer.made <= start < answer.until:
            return UNKNOWN
        name = str(e.get("recurringEventId") or e["id"]) + (f"@{inst}" if inst else "")
    except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
        return UNKNOWN
    return answer.own.get(name, answer.usual)

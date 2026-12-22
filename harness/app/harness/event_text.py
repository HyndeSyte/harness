"""The notes and the place a calendar change carries for its event: what was asked, what the event holds already, and
the words for it. Notes are added under an event's own, never over them; a place replaces the one there."""
from __future__ import annotations

import html
import re

OPS = ("add", "add_series", "move")        # the changes that can carry notes
MAX_NOTES = 1000


def asked(c: dict) -> dict:
    """The place and notes a change gives, without the empty ones."""
    out = {"location": str(c.get("location") or "").strip(), "notes": str(c.get("notes") or "").strip()}
    return {k: v for k, v in out.items() if v}


def move_key(c: dict) -> tuple:
    """What a move writes besides its times, so two that differ only in it aren't one change. A new event's isn't
    part of what names it: it keeps its one id."""
    return tuple(asked(c).items()) if c.get("op") == "move" else ()


def _lines(text: str) -> list[str]:
    """A text's lines, letter for letter, but for spacing and the calendar's own markup for a line break."""
    rows = re.split(r"\n|<br\s*/?>", html.unescape(text or ""))
    return [" ".join(r.split()) for r in rows if r.strip()]


def missing(want: dict, place: str, notes: str) -> dict:
    """What of `want` an event with this place and these notes doesn't hold: of the notes, only the lines."""
    have = set(_lines(notes))
    left = {"location": want.get("location", "") if _lines(want.get("location", "")) != _lines(place) else "",
            "notes": "\n".join(r for r in want.get("notes", "").split("\n") if not set(_lines(r)) <= have)}
    return {k: v for k, v in left.items() if v}


def joined(notes: str, more: str) -> str:
    return f"{notes.rstrip()}\n{more}" if (notes or "").strip() else more


def fields(want: dict, event: dict) -> dict:
    """What to write on a Google event, as it is now, so it holds `want`."""
    left = missing(want, event.get("location") or "", event.get("description") or "")
    out = {"location": left["location"]} if "location" in left else {}
    if "notes" in left:
        out["description"] = joined(event.get("description") or "", left["notes"])
    return out


def said(want: dict) -> str:
    """"the place and the note"."""
    return " and ".join(w for k, w in (("location", "the place"), ("notes", "the note")) if k in want)


def words(want: dict, copies: bool = False) -> str:
    """", with the note", for a line that ends with its calendars, which stay last. A Family copy carries neither."""
    return f", with {said(want)}{' on Gmail' if copies else ''}" if want else ""


def unsaid(c: dict) -> dict:
    """What a change gives that its line doesn't show yet: an add's place is on it."""
    return {k: v for k, v in asked(c).items() if c.get("op") in OPS and (k == "notes" or c["op"] == "move")}

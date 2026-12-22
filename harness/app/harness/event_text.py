"""The notes and the place a calendar change carries for its event: what was asked, what the event holds already, and
the words for it."""
from __future__ import annotations

import html
import re

OPS = ("add", "add_series")        # the changes that can carry notes
MAX_NOTES = 1000


def asked(c: dict) -> dict:
    """The place and notes a change gives, without the empty ones."""
    out = {"location": str(c.get("location") or "").strip(), "notes": str(c.get("notes") or "").strip()}
    return {k: v for k, v in out.items() if v}


def _lines(text: str) -> str:
    """A text's lines, compared without spacing, case or the calendar's own markup for a line break."""
    rows = re.split(r"\n|<br\s*/?>", html.unescape(text or ""))
    return "\n" + "".join(" ".join(r.split()).casefold() + "\n" for r in rows if r.strip())


def missing(want: dict, place: str, notes: str) -> dict:
    """What of `want` an event with this place and these notes doesn't hold."""
    have = {"location": _lines(want.get("location", "")) == _lines(place),
            "notes": _lines(want.get("notes", "")) in _lines(notes)}
    return {k: v for k, v in want.items() if not have[k]}


def said(want: dict) -> str:
    """"the place and the note"."""
    return " and ".join(w for k, w in (("location", "the place"), ("notes", "the note")) if k in want)

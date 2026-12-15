"""Classes of Family events for the one sync (ONESYNC.md, Planning), from the stored meaning judgments.

No model is called here: the judgments are made and stored by meaning.py, and this only reads them.
A Family event with no usable judgment yet is "" (not judged), which the planner treats as provisional."""
from __future__ import annotations

from . import caldav, meaning
from .ledger import Ledger
from .sync_model import CLS_ATTEND, CLS_KIDS, CLS_NONE, CLS_SCHOOL, CLS_UNKNOWN, Src

# A judgment's obligation types, strongest first: the first one found decides the class.
_ORDER = (("supervision", CLS_KIDS), ("transport", CLS_SCHOOL), ("presence", CLS_ATTEND),
          ("hard_unavailable", CLS_ATTEND))


def class_of(j: meaning.Judgment | None) -> str:
    if j is None:
        return CLS_UNKNOWN
    have = {ob.type for ob in j.obligations}
    return next((cls for t, cls in _ORDER if t in have), CLS_NONE)


def classes(ledger: Ledger, family: list[Src], raw: dict[str, str], tz: str, name: str = "") -> dict[str, str]:
    """Each Family source key to its class. raw: resource id (href) -> its .ics text, so a series is
    judged once and an override on its own, exactly as meaning.py groups them. Sources meaning.py
    skips (blocks the App made, his own events by name) are CLS_NONE: nothing is derived from them."""
    by_item: dict[int, Src] = {}
    items: list[caldav.Item] = []
    for s in family:
        if s.ours or s.cancelled:
            continue
        item = caldav.Item(occ=s.occurrence(), href=s.ext_id, etag="", data=raw.get(s.ext_id, ""))
        by_item[id(item)] = s
        items.append(item)
    out = {s.key: CLS_NONE for s in family}
    for ev in meaning.events_of(items, tz, name).values():
        cls = class_of(meaning.last_good(meaning.stored(ledger, ev.key)))
        for item in ev.occurrences:
            src = by_item.get(id(item))
            if src is not None:
                out[src.key] = cls
    return out

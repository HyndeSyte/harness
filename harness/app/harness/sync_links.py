"""Which Family events are the Family half of an add he asked for on both calendars (ONESYNC.md, Planning rule 7).

calendar_change.py gives each add its own fixed id, made from its proposal and its place in it: "hm-" and 32 hex
on Family, "cm" and 32 hex on Gmail. So the proposals say which two ids belong to one request, whatever either
event is called or moved to since. Two adds of one proposal, one per calendar, with the title, times and repeat he
asked for the same, are one event. Nothing else is: the same title and times on two events no one request made
says nothing.

Read only: no calendar, no write."""
from __future__ import annotations

import json

from . import calendar_change, effects
from .ledger import Ledger


def asked_on_both(ledger: Ledger) -> dict[str, str]:
    """{the Family half's uid: the Gmail half's event id}, from every calendar change he was offered. An id
    whose event was never written, or was taken off since, matches nothing on the calendars."""
    out: dict[str, str] = {}
    for row in ledger.db.execute("SELECT id, params_json FROM proposals WHERE effect_type=? ORDER BY created_at, id",
                                 (effects.CALENDAR_CHANGE,)):
        try:
            changes = json.loads(row["params_json"])["changes"]
        except (ValueError, KeyError, TypeError):
            continue
        adds = [(i, c) for i, c in enumerate(changes if isinstance(changes, list) else ())
                if isinstance(c, dict) and c.get("op") in ("add", "add_series")]
        if {c.get("calendar") for _, c in adds} < {"gmail", "family"}:
            continue
        keys = calendar_change.kept_keys(ledger, row["id"])
        halves: dict[tuple, dict[str, list[str]]] = {}
        for i, c in adds:
            if c.get("calendar") not in ("gmail", "family"):
                continue
            key = keys[i] if i < len(keys) else f"{row['id']}:{i}"
            asked = (c["op"], calendar_change.exact_title(str(c.get("title") or "")),
                     *(str(c.get(k) or "") for k in ("start", "end", "days", "until", "every")))
            halves.setdefault(asked, {}).setdefault(c["calendar"], []).append(key)
        for pair in halves.values():
            # One event asked for twice over in one request is two on each calendar: first with first.
            for fam, gm in zip(pair.get("family", ()), pair.get("gmail", ())):
                out[calendar_change.fixed_uid(fam, "hm-")] = calendar_change.fixed_uid(gm, "cm")
    return out

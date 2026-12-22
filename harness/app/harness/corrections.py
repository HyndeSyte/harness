"""A second change for the same message: he sees the first one is wrong, and Cain hands over a corrected one.

Cain names the message a change rests on, so a correction arrives on a message whose request is done already. An exact
retry of that request must never write twice; anything else is his correction, and runs as a request of its own,
linked to the message (job_parent, job_parts), with its own receipt and undo. The finished request is never reopened.

`judge` compares the change handed over with what the message's requests have done, read from the record alone, and
says what to do with it. Whatever it doesn't run, it says, so nothing is dropped without a word:

* the same request again: already done (or done and undone since), nothing more;
* a card of that message still open, or a change or an undo of it still being written: not started, hand it over again;
* anything about an event he turned down a card for: left out, since that needs his new word;
* a part of it done already: left out and named, unless the message changed that event again since. Then the calendar
  decides, read fresh as for any change;
* an add where this message already added that event at another time or with another end or place: not started, since
  it would leave two. Cain hands over a move, or says he wants both by handing over both adds together.
"""
from __future__ import annotations

import json
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, timezone

from . import effects
from .calendar_change import NOTE_HEAD, _day_words, fit, scope_guard
from .ledger import Ledger

REOPENS = ("needs_clarification", "answered", "no_action", "failed", "cancelled")   # run again in place
UNDOING = ("requested", "undoing", "settling")
_WHY = {"proposed": "its card is waiting for his choice", "approved": "it's being done", "executed": "it's done",
        "received": "it's being done", "running": "it's being done", "declined": "he turned down its card",
        "expired": "its card ran out"}
_ADDS = ("add", "add_series")
_TAKES_OFF = ("remove", "end_series")


@dataclass
class Verdict:
    """What to do with a change handed over again: `status` and `words` to answer with, or, with no status, the
    changes to run (`left`), what was left out (`notes`), and the request it runs in place of (`lead`, reopened)
    or None for a request of its own."""
    status: str = ""
    words: str = ""
    left: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    lead: str | None = None


def form(c: dict) -> str:
    """One change in a stable form: the same however its spacing, empty fields, time zone offset or order of dates
    were written. A title only finds an event for anything but an add, so its capitals count for an add alone."""
    out = {}
    for key, value in c.items():
        v = " ".join(unicodedata.normalize("NFC", str(value)).split())
        if not v or (key == "every" and v == "1"):         # 1: every week, the same as not said
            continue
        if key in ("start", "end") and "T" in v:
            v = _instant(v)
        elif key in ("dates", "days"):
            v = ",".join(sorted({x for x in v.split(",") if x}))
        elif key == "title" and c.get("op") not in _ADDS:
            v = v.casefold()
        out[key] = v
    return json.dumps(out, sort_keys=True, ensure_ascii=False)


def _instant(text: str) -> str:
    try:
        return datetime.fromisoformat(text).astimezone(timezone.utc).isoformat()
    except ValueError:
        return text


def _by_day(c: dict) -> list[dict]:
    """A removal of several dates is one change for each, so one of them done already is told from the rest."""
    days = [d for d in str(c.get("dates", "")).split(",") if d]
    return [{**c, "dates": d} for d in days] if c.get("op") == "remove" and len(days) > 1 else [c]


def _whole(changes: list[dict]) -> list[str]:
    return sorted({form(one) for c in changes for one in _by_day(c)})


def _alike(a: dict, b: dict) -> bool:
    return bool(fit(a["title"], b["title"]) or fit(b["title"], a["title"]))


def _changes(raw: str | None) -> list[dict]:
    try:
        got = json.loads(raw or "null")
        return [c for c in got["changes"] if isinstance(c, dict)]
    except (ValueError, KeyError, TypeError):
        return []


def family(ledger: Ledger, root: str) -> list[str]:
    return list(dict.fromkeys([root] + json.loads(ledger.get_meta(f"job_parts:{root}") or "[]")))


def judge(ledger: Ledger, in_flight, root: str, params: dict, *, answering: bool = False) -> Verdict:
    """`root`: the message's own request. `in_flight`: whether a proposal is approved and not settled
    (CalendarChange.in_flight). `answering`: Cain is still waiting for the answer to an earlier handover of it."""
    ids = family(ledger, root)
    states = {j: (ledger.job(j) or {"state": ""})["state"] for j in ids}
    marks = ",".join("?" * len(ids))
    rows = ledger.db.execute(
        "SELECT p.id, p.job_id, p.state, p.params_json, x.state AS outcome, x.undo_state FROM proposals p"
        f" LEFT JOIN calendar_changes x ON x.proposal_id=p.id WHERE p.effect_type=? AND p.job_id IN ({marks})"
        " ORDER BY p.created_at, p.rowid", (effects.CALENDAR_CHANGE, *ids)).fetchall()
    card = any(r["state"] == "proposed" for r in rows) or "proposed" in states.values()
    moving = answering or any(st in ("received", "running", "approved") for st in states.values()) or any(
        in_flight(r["id"]) or r["undo_state"] in UNDOING for r in rows)

    def already(why: str, more: str = "") -> Verdict:
        return Verdict("already", f"That message's request was already taken ({why}). Nothing more was done.{more}")

    # -- the very same request again ---------------------------------------------------------------------------
    want, his = _whole(params["changes"]), ledger.job_text(root).split(NOTE_HEAD, 1)[0]
    ran = [j for j in ids if states[j] not in REOPENS and _whole(_changes(ledger.get_meta(f"job_change:{j}"))) == want]
    if ran:
        job = ran[-1]
        mine = [i for i, r in enumerate(rows) if r["job_id"] == job and r["state"] == "executed"]
        if any(rows[i]["undo_state"] in UNDOING for i in mine):
            return already("it was done, and is being undone")
        if mine and all(rows[i]["undo_state"] == "undone" for i in mine):
            return already("it was done, and has been undone since")
        its = {x for c in params["changes"] for x in _held(c, his)}       # its own part on a card isn't a later one
        if mine and any(r["state"] == "executed" and r["undo_state"] != "undone"
                        and not set(_whole(_changes(r["params_json"]))) <= its for r in rows[mine[-1] + 1:]):
            return already("it was done, and another change from that message was made after it",
                           " If he wants it back as it was, that is an undo of the later change.")
        return already(_WHY.get(states[job], "it isn't open to change"))

    # -- a different one: never beside a card, a write or an undo of the same message -----------------------------
    if card or moving:
        what = ("a card from that message is still waiting for his choice" if card and not moving else
                "an earlier change from that message is still being made or undone")
        return Verdict("busy", f"Not started: {what}, so nothing of this change was done. Hand it over again once "
                               "that's settled.")
    lead = ledger.get_meta(f"job_rerun:{root}") or root     # the message's newest request (controller)
    lead = lead if lead in states else root

    # -- what of it is done already, and what would be there twice -----------------------------------------------
    done = [(n, one) for n, r in enumerate(rows) if r["state"] == "executed" and r["undo_state"] != "undone"
            and (r["outcome"] or "done") in ("done", "landed_late") for c in _changes(r["params_json"])
            for one in _by_day(c)]
    # An add that may be on the calendar: also one of a request that only partly went through or wasn't confirmed.
    added = [(n, c) for n, r in enumerate(rows) if r["undo_state"] != "undone" and (
        r["state"] == "executed" or r["undo_state"] == "open" or r["outcome"] == "unverified")
        for c in _changes(r["params_json"]) if c["op"] in _ADDS]
    turned_down = [c for r in rows if r["state"] == "declined" for c in _changes(r["params_json"])]
    left, notes = [], []
    for c in params["changes"]:
        if any(_alike(c, t) for t in turned_down):
            notes.append(f"Not done: {_named(c, [])}. He turned down a card about that from this message, so it "
                         "needs his word in a new one.")
            continue
        keep = [one for one in _by_day(c) if not _stands(one, done, his)]
        if len(keep) == len(_by_day(c)):
            left.append(c)
            continue
        if keep:
            left.append({**c, "dates": ",".join(one["dates"] for one in keep)})
        notes.append(f"Already done from that message, so not done again: {_named(c, keep)}.")
    if not left:
        return already("nothing in it is left to do", " " + " ".join(notes))
    asked = set(want)
    for c in left:
        twin = next((e for n, e in added if c["op"] in _ADDS and e["calendar"] == c["calendar"] and _alike(c, e)
                     and form(e) not in asked and not _gone(e, n, done) and not _replaced(e, n, done, left, c)), None)
        if twin is not None:
            return Verdict("refused", (
                f"Not started: \u201c{twin['title']}\u201d was already added from that message, and this would add a "
                "second one. To change its day, time or end, hand over a move of it. To change anything else about it, "
                "hand over its removal, then the new one once that's done. If he wants both, hand over both adds "
                "together. Nothing more was done."))
    return Verdict(left=left, notes=notes, lead=lead if states[lead] in REOPENS else None)


def _stands(c: dict, done: list[tuple[int, dict]], his: str) -> bool:
    """`c`, held to his words as the runner will hold it (scope_guard), was done from this message, and nothing done
    from it since touched that event: a removal only when no add or move put one there again, an add only when none
    took it off, anything else only when it's the last word on that event."""
    forms = _held(c, his)
    when = max((n for n, d in done if form(d) in forms), default=None)
    if when is None:
        return False
    if c["op"] in _TAKES_OFF:          # one request may take an event off and add it again: not the last word
        return not any(n >= when and (_takes(c, d, {d["start"][:10]}) if d["op"] in ("add", "move") else
                                      d["op"] == "add_series" and fit(c["title"], d["title"])) for n, d in done)
    if c["op"] in _ADDS:
        return not _gone(c, when, done)
    return not any(n > when and form(d) not in forms and _alike(c, d) for n, d in done)


def _held(c: dict, his: str) -> set[str]:
    run, decide, _ = scope_guard([c], his)
    return {form(one) for x in run + decide for one in _by_day(x)}


def _takes(d: dict, e: dict, days: set[str]) -> bool:
    """Whether the removal `d` takes off the event `e` puts there on one of `days`: his words for it are in its title,
    as the calendar's own search asks (never the other way: taking off "Drive to PT" leaves "PT")."""
    return d["op"] in _TAKES_OFF and bool(fit(d["title"], e["title"])) and (
        d["op"] == "end_series" or (e["op"] != "add_series" and bool(days & set(d["dates"].split(",")))))


def _days(e: dict, when: int, done: list[tuple[int, dict]]) -> set[str]:
    """The day the event `e` added is on, and each day this message moved it to since."""
    days = {e["start"][:10]}
    for n, d in done:
        if n > when and d["op"] == "move" and d["dates"] in days and _alike(d, e):
            days.add(d["start"][:10])
    return days


def _gone(e: dict, when: int, done: list[tuple[int, dict]]) -> bool:
    """Whether this message took the event it added off again."""
    days = _days(e, when, done)
    return any(n > when and _takes(d, e, days) for n, d in done)


def _replaced(e: dict, when: int, done: list[tuple[int, dict]], left: list[dict], c: dict) -> bool:
    """The change itself takes the earlier one off and adds it at another time. At the same start the add would find
    the old one still there and add nothing, and the removal would leave him with neither."""
    days = _days(e, when, done)
    return _instant(e["start"]) != _instant(c["start"]) and any(
        d["calendar"] == e["calendar"] and _takes(d, e, days) for d in left)


def _named(c: dict, keep: list[dict]) -> str:
    what = {"add": "adding", "add_series": "adding", "remove": "taking off", "end_series": "ending", "move": "moving",
            "remove_runs": "taking off", "rule": "the rule for"}.get(c["op"], "changing")
    still = {one["dates"] for one in keep}
    days = [_day_words(date.fromisoformat(d)) for d in str(c.get("dates", "")).split(",") if d and d not in still]
    return f"{what} \u201c{c['title']}\u201d" + (f" ({', '.join(days)})" if days else "")

"""A second change for the same message: he sees the first one is wrong, and Cain hands over a corrected one.

An exact retry never writes twice; anything else is his correction, and runs as a request of its own linked to the
message. `judge` says which it is, and names whatever it leaves out, so nothing is dropped without a word.

Which event a finished change wrote comes from its own record (id and calendar), never from titles and dates of past
requests; whether it stands, and where, is a read of it by that id now. A change with no such record is left to the
normal path, which reads the calendars itself.
"""
from __future__ import annotations

import json
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from . import effects, ical
from .calendar_change import NOTE_HEAD, Refuse, _day_words, fit, scope_guard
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
    """`status` and `words` to answer with, or the changes to run (`left`), what was left out (`notes`), and the
    request to run again in place (`lead`), None for one of its own."""
    status: str = ""
    words: str = ""
    left: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    lead: str | None = None


def form(c: dict) -> str:
    """One change in a stable form, however its spacing, empty fields, offset or order of dates were written. A title's
    capitals count for an add alone: for anything else it only finds an event."""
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


def _changes(raw: str | None) -> list[dict]:
    try:
        got = json.loads(raw or "null")
        return [c for c in got["changes"] if isinstance(c, dict)]
    except (ValueError, KeyError, TypeError):
        return []


def family(ledger: Ledger, job_id: str) -> list[str]:
    """Every request of the message this one belongs to. One he sent while a change was being written is itself a part
    of that change's (controller._handover)."""
    root = ledger.get_meta(f"job_parent:{job_id}") or job_id
    return list(dict.fromkeys([root, job_id] + [
        part for j in (root, job_id) for part in json.loads(ledger.get_meta(f"job_parts:{j}") or "[]")]))


class _Unread(Exception):
    pass


@dataclass
class _Wrote:
    """An event a change of this message wrote or took off: which change did, and (calendar, id, day of a series)."""
    row: int
    change: int
    off: bool
    key: tuple[str, str, str]
    ident: str


def _record(n: int, changes: list[dict], raw: str | None) -> list[_Wrote]:
    """What one change's own record (calendar_changes.settle_json) says it wrote, by id."""
    try:
        parts = json.loads(raw or "{}").get("parts") or []
    except (ValueError, AttributeError):
        return []
    out, forms = [], [form(c) for c in changes]
    for part in parts:
        if not any(step.get("status") in ("landed", "trying", "unsure") for step in part.get("steps") or []):
            continue
        for b in part.get("bound") or []:
            day = b.get("instance", "") if b.get("scope") == "occurrence" else ""
            key = (b["calendar"], b["series"], day)
            out.append(_Wrote(n, b.get("change", -1), b.get("op") != "move", key, b["id"]))
        for e in part.get("expect") or []:
            if e.get("kind") == "there" and form(part.get("change") or {}) in forms:
                out.append(_Wrote(n, forms.index(form(part["change"])), False, (e["calendar"], e["id"], ""), e["id"]))
    return out


def _live(cc, w: _Wrote) -> tuple | None:
    """The event as it is on the calendar now, read by its id: (title, start, (first day, last day)), or None when it's
    gone."""
    try:
        if w.key[0] == "gmail":
            kind, ev = cc.google.look(cc._gmail_address(), w.ident)
            if kind in ("ok", "gone"):
                gone = kind == "gone" or ev.get("status") == "cancelled"
                if gone:
                    return None
                start, end = cc._gmail_when(ev.get("start")), cc._gmail_when(ev.get("end"))
                return ev.get("summary", ""), start, cc._span(start, end)
        else:
            out, body = cc.client.fetch(cc.client.href_for(w.ident.removesuffix(".ics")))
            if out.kind == "gone":
                return None
            if out.kind == "ok":
                near = [cc._today() - timedelta(days=30), cc._today() + timedelta(days=effects.MAX_DAYS_AHEAD)]
                return next(((occ.summary, occ.start, cc._span(occ.start, occ.end))
                             for occ in cc._occurrences(body, *cc._bounds(near)) if w.key[2] in ("", occ.instance)), None)
    except (Refuse, ical.Unreadable, ValueError, KeyError, TypeError, AttributeError) as e:
        raise _Unread from e
    raise _Unread


def judge(ledger: Ledger, cc, job_id: str, params: dict, *, answering: bool = False) -> Verdict:
    """`job_id`: the message's own request. `answering`: Cain still waits for an earlier handover of it."""
    ids = family(ledger, job_id)
    states = {j: (ledger.job(j) or {"state": ""})["state"] for j in ids}
    rows = ledger.db.execute(
        "SELECT p.id, p.job_id, p.state, p.params_json, x.state AS outcome, x.undo_state, x.settle_json"
        " FROM proposals p LEFT JOIN calendar_changes x ON x.proposal_id=p.id WHERE p.effect_type=? AND p.job_id IN"
        " (SELECT value FROM json_each(?)) ORDER BY p.created_at, p.rowid",
        (effects.CALENDAR_CHANGE, json.dumps(ids))).fetchall()
    card = any(r["state"] == "proposed" for r in rows) or "proposed" in states.values()
    moving = answering or any(st in ("received", "running", "approved") for st in states.values()) or any(
        cc.in_flight(r["id"]) or r["undo_state"] in UNDOING for r in rows)
    his = ledger.job_text(job_id).split(NOTE_HEAD, 1)[0]

    def already(why: str, more: str = "") -> Verdict:
        return Verdict("already", f"That message's request was already taken ({why}). Nothing more was done.{more}")

    def busy(what: str) -> Verdict:
        return Verdict("busy", f"Not started: {what}, so nothing of this change was done. Hand it over again once "
                               "that's settled.")

    # The very same request again, as it was handed over.
    want = _whole(params["changes"])
    ran = [j for j in ids if states[j] not in REOPENS and _whole(_changes(
        ledger.get_meta(f"job_asked:{j}") or ledger.get_meta(f"job_change:{j}"))) == want]
    if ran:
        job = ran[-1]
        mine = [i for i, r in enumerate(rows) if r["job_id"] == job and r["state"] == "executed"]
        if any(rows[i]["undo_state"] in UNDOING for i in mine):
            return already("it was done, and is being undone")
        if mine and all(rows[i]["undo_state"] == "undone" for i in mine):
            return already("it was done, and has been undone since")
        its = {x for c in params["changes"] for x in _held(c, his)}       # its own part on a card isn't a later one
        if mine and any(r["state"] == "executed" and r["undo_state"] != "undone" and _done(one) not in its
                        for r in rows[mine[-1] + 1:] for c in _changes(r["params_json"]) for one in _by_day(c)):
            return already("it was done, and another change from that message was made after it",
                           " If he wants it back as it was, that is an undo of the later change.")
        return already(_WHY["proposed"] if card else _WHY.get(states[job], "it isn't open to change"))

    # A different one: never beside a card, a write or an undo of the same message.
    if moving:
        return busy("an earlier change from that message is still being made or undone")
    if card:
        return busy("a card from that message is still waiting for his choice")
    lead = ledger.get_meta(f"job_rerun:{job_id}") or job_id     # the message's newest request (controller)

    asked = [_changes(r["params_json"]) for r in rows]
    turned_down = [c["title"] for r, cs in zip(rows, asked) if r["state"] == "declined" for c in cs]
    wrote = [w for n, r in enumerate(rows) if r["undo_state"] != "undone"
             for w in _record(n, asked[n], r["settle_json"])]
    done = [(n, i, one) for n, r in enumerate(rows) if r["state"] == "executed" and r["undo_state"] != "undone"
            and (r["outcome"] or "done") in ("done", "landed_late")
            for i, c in enumerate(asked[n]) for one in _by_day(c)]

    def day(start) -> str:
        return (start.astimezone(ZoneInfo(cc.tz)).date() if isinstance(start, datetime) else start).isoformat()

    def deals(d: dict, w: _Wrote, start, c: dict) -> bool:
        """Another part of the same request moves or takes off the event as it stands. Not one taken off at the start
        the new one has: the add would find it still there and add nothing, and he'd have neither."""
        if d["calendar"] != w.key[0] or not fit(d["title"], c["title"]) or d["op"] not in (*_TAKES_OFF, "move"):
            return False
        return d["op"] == "end_series" or day(start) in d["dates"].split(",") and (
            d["op"] == "move" or _instant(start.isoformat()) != _instant(c["start"]))

    def standing(c: dict, since: int = 0) -> list[tuple]:
        """What this message put on that calendar, from its change number `since` on, that fits and is there now."""
        out = []
        for w in wrote:
            if not w.off and w.row >= since and w.key[0] == c["calendar"] and not any(
                    x.off and _covers(x, w) for x in wrote if x.row > w.row):
                now = _live(cc, w)
                if now is not None and (fit(c["title"], now[0]) or c["op"] in _ADDS and fit(now[0], c["title"])):
                    out.append((w, *now[1:]))
        return out

    def stands(c: dict) -> bool:
        """Done from this message, which hasn't changed that event again since. A removal is done again only for an
        event the message itself has put there since."""
        forms = _held(c, his)
        last = max(((n, i) for n, i, one in done if _done(one) in forms), default=None)
        if last is None:
            return False
        if c["op"] in _TAKES_OFF:
            return not any(c["op"] == "end_series" or first.isoformat() <= c["dates"] <= end.isoformat()
                           for _, _, (first, end) in standing(c, last[0]))      # any day it covers, not its first alone
        mine = [w for w in wrote if (w.row, w.change) == last]
        return bool(mine) and not any(_covers(x, w) and (x.off or c["op"] not in _ADDS)
                                      for w in mine for x in wrote if x.row > w.row)

    try:
        left, notes = [], []
        for c in params["changes"]:
            if any(fit(c["title"], t) or fit(t, c["title"]) for t in turned_down):
                notes.append(f"Not done: {_named(c, [])}. He turned down a card about that from this message, so it "
                             "needs his word in a new one.")
                continue
            days = _by_day(c)
            keep = [one for one in days if not stands(one)]
            if keep:
                left.append(c if len(keep) == len(days) else {**c, "dates": ",".join(x["dates"] for x in keep)})
            if len(keep) < len(days):
                notes.append(f"Already done from that message, so not done again: {_named(c, keep)}.")
        if not left:
            return already("he turned down its card" if all(x.startswith("Not done") for x in notes) else
                           "nothing in it is left to do", " " + " ".join(notes))
        # An add beside an event this message put there itself would leave two.
        for c in left:
            for w, start, _ in standing(c) if c["op"] in _ADDS else ():
                if form(asked[w.row][w.change]) in want or any(deals(d, w, start, c) for d in left):
                    continue
                return Verdict("refused", (
                    f"Not started: that message already put \u201c{c['title']}\u201d on the calendar, and this would "
                    "add a second one. To change its day, time or end, hand over a move of it. For anything else, hand "
                    "over its removal (or the end of its series), then the new one once that's done. If he wants both, "
                    "hand over both together. Nothing more was done."))
    except _Unread:
        return busy("I couldn't read that calendar just now")
    return Verdict(left=left, notes=notes, lead=lead if states[lead] in REOPENS else None)


def _covers(x: _Wrote, w: _Wrote) -> bool:
    """`x` is about the event `w` is, or the whole series it's a day of."""
    return x.key == w.key or x.key == (*w.key[:2], "")


def _held(c: dict, his: str) -> set[str]:
    """`c` as a proposal holds it: kept to what his words said."""
    run, decide, _ = scope_guard([c], his)
    return {_done(one) for x in run + decide for one in _by_day(x)}


def _done(c: dict) -> str:
    """An event taken off is off, whatever the change said of its Family copy (kind)."""
    return form({**c, "kind": ""} if c["op"] == "remove" else c)


def _named(c: dict, keep: list[dict]) -> str:
    what = {"add": "adding", "add_series": "adding", "remove": "taking off", "end_series": "ending", "move": "moving",
            "remove_runs": "taking off", "rule": "the rule for"}.get(c["op"], "changing")
    still = {one["dates"] for one in keep}
    days = [_day_words(date.fromisoformat(d)) for d in str(c.get("dates", "")).split(",") if d and d not in still]
    return f"{what} \u201c{c['title']}\u201d on {c['calendar'].title()}" + (f" ({', '.join(days)})" if days else "")

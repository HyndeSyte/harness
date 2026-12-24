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
from datetime import date, datetime, time, timedelta, timezone
from typing import Iterable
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
_PUTS = (*_ADDS, "move")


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


def forms(ledger: Ledger, job_id: str) -> list[dict]:
    """Every form run for the message, oldest first, never rewritten: [{"form": [...], "job": its request}]."""
    try:
        got = json.loads(ledger.get_meta(f"job_forms:{family(ledger, job_id)[0]}") or "[]")
        return [e for e in got if isinstance(e, dict)] if isinstance(got, list) else []
    except ValueError:
        return []


def remember(ledger: Ledger, job_id: str, target: str, changes, db) -> None:
    """One more form run for the message, added to its list."""
    ledger.set_meta(f"job_forms:{family(ledger, job_id)[0]}",
                    json.dumps([*forms(ledger, job_id), {"form": _whole(
                        [c for c in changes if isinstance(c, dict)] if isinstance(changes, list) else []),
                        "job": target}]), db)


def version(ledger: Ledger, cc, job_id: str) -> str:
    """Everything of the message a card, a write or an undo changes: read before judging and again inside the write."""
    ids = family(ledger, job_id)
    rows = ledger.db.execute(
        "SELECT j.id, j.state, p.id AS pid, p.state AS ps, x.state AS xs, x.undo_state FROM jobs j LEFT JOIN"
        " proposals p ON p.job_id=j.id LEFT JOIN calendar_changes x ON x.proposal_id=p.id WHERE j.id IN"
        " (SELECT value FROM json_each(?)) ORDER BY j.id, p.id", (json.dumps(ids),)).fetchall()
    return json.dumps([ids, [list(r) + [bool(r["pid"] and cc.in_flight(r["pid"]))] for r in rows],
                       ledger.get_meta(f"job_forms:{ids[0]}")], default=str)


class _Unread(Exception):
    pass


class _Say(Exception):
    """Refused, in the words judge() kept for it (its own, never an error's text)."""


def _landed(raw: str | None) -> bool:
    """A step of that change's record landed."""
    try:
        return any(s.get("status") == "landed" for p in json.loads(raw or "{}").get("parts") or []
                   for s in p.get("steps") or [])
    except (ValueError, AttributeError):
        return False


@dataclass
class _Wrote:
    """An event a change of this message wrote or took off: which change did, and (calendar, id, day of a series).
    `ends`: it ended a series, whose days before that stay."""
    row: int
    change: int
    off: bool
    key: tuple[str, str, str]
    ident: str
    ends: bool = False
    sure: bool = True                  # landed, never only tried or unsure


def _record(n: int, changes: list[dict], raw: str | None) -> list[_Wrote]:
    """What one change's own record (calendar_changes.settle_json) says it wrote, by id."""
    try:
        parts = json.loads(raw or "{}").get("parts") or []
    except (ValueError, AttributeError):
        return []
    out, forms = [], [form(c) for c in changes]
    for part in parts:
        steps = part.get("steps") or []
        said = {step.get("status") for step in steps}
        if not said & {"landed", "trying", "unsure"}:
            continue
        for b in part.get("bound") or []:
            day = b.get("instance", "") if b.get("scope") == "occurrence" else ""
            key = (b["calendar"], b["series"], day)
            own = [s for s in steps if any(f.get("calendar") == b["calendar"] and f.get("series") == b["series"] and (
                not day or f.get("instance") in ("", day)) for f in (s.get("spec") or {}).get("found") or [])]
            out.append(_Wrote(n, b.get("change", -1), b.get("op") != "move", key, b["id"], b.get("op") == "end",
                              all(s.get("status") == "landed" for s in own or steps)))   # its own step, or all
        for e in part.get("expect") or []:
            if e.get("kind") == "there" and form(part.get("change") or {}) in forms:
                out.append(_Wrote(n, forms.index(form(part["change"])), False, (e["calendar"], e["id"], ""), e["id"],
                                  sure="landed" in said))
    return out


@dataclass
class _Now:
    """That event as the calendar has it now. A series starts at its first day; _on says which days it has."""
    title: str
    start: date | datetime
    end: date | datetime
    series: bool
    raw: str = ""                      # a Family event's text, or the time zone Google keeps a Gmail one in


def _live(cc, w: _Wrote) -> _Now | None:
    """The event as it is on the calendar now, read by its id, or None when it's gone."""
    try:
        if w.key[0] == "gmail":
            kind, ev = cc.google.look(cc._gmail_address(), w.ident)
            if kind == "gone" or kind == "ok" and ev.get("status") == "cancelled":
                return None
            if kind == "ok":
                start, end = cc._gmail_when(ev.get("start")), cc._gmail_when(ev.get("end"))
                cc._span(start, end)                           # one that can't be placed is unread
                return _Now(ev.get("summary", ""), start, end, bool(ev.get("recurrence")),
                            ev["start"].get("timeZone") or cc.tz)
        else:
            out, body = cc.client.fetch(cc.client.href_for(w.ident.removesuffix(".ics")))
            if out.kind == "gone":
                return None
            if out.kind == "ok":
                has = _family(cc, w, body, cc._today() - timedelta(days=30),
                              cc._today() + timedelta(days=effects.MAX_DAYS_AHEAD))
                return next((_Now(o.summary, o.start, o.end, bool(o.instance) and not w.key[2], body)
                             for o in has), None)
    except (Refuse, ical.Unreadable, ValueError, KeyError, TypeError, AttributeError) as e:
        raise _Unread from e
    raise _Unread


def _family(cc, w: _Wrote, body: str, first: date, last: date) -> list:
    """What a Family event has between two days."""
    start, end = cc._bounds([first, last])
    got = ical.window(body, start=start, end=end, tz=cc.tz)
    if got.unreadable:
        raise _Unread
    return [o for o in got.occurrences if w.key[2] in ("", o.instance)]


def _on(cc, w: _Wrote, now: _Now, day: str) -> date | datetime | None:
    """When what covers that day starts, or None when nothing of the event does. A series has the days its rule and end
    give it, without those taken off, and with one moved there."""
    d = date.fromisoformat(day)

    def there(start, end) -> bool:
        first, last = cc._span(start, end)
        return first <= d <= last

    if not now.series:
        return now.start if there(now.start, now.end) else None
    try:
        if w.key[0] == "family":
            return next((o.start for o in _family(cc, w, now.raw, d, d) if there(o.start, o.end)), None)
        # That day by its own id first: Google's list can be behind a write made just now.
        address, uid, first = cc._gmail_address(), f"{w.ident}_{d:%Y%m%d}", now.start
        if isinstance(now.start, datetime):
            zone = ZoneInfo(now.raw)
            at = datetime.combine(d, now.start.astimezone(zone).time(), zone)
            uid = f"{w.ident}_{at.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}"
            first = now.start.astimezone(zone).date()
        kind, ev = cc.google.look(address, uid) if d >= first else ("gone", None)    # none before it
        if kind not in ("ok", "gone"):
            raise _Unread
        if kind == "ok" and ev.get("status") != "cancelled":
            start = cc._gmail_when(ev.get("start"))
            if there(start, cc._gmail_when(ev.get("end"))):
                return start
        return next((f.start for f in cc._read("gmail", [d])[0]
                     if f.series == w.ident and f.instance != uid and f.first <= d <= f.last), None)
    except (Refuse, ical.Unreadable, ValueError, KeyError, TypeError, AttributeError) as e:
        raise _Unread from e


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
    hist = forms(ledger, job_id)
    ran = [j for j in ids if states[j] not in REOPENS and _whole(_changes(
        ledger.get_meta(f"job_asked:{j}") or ledger.get_meta(f"job_change:{j}"))) == want]
    last = {e.get("job"): e.get("form") for e in hist}      # run again in place, a request did only its newest form
    ran += [e["job"] for e in hist if e.get("form") == want and e.get("job") in states and not (
        states[e["job"]] in REOPENS and last[e["job"]] == want) and e["job"] not in ran]   # a stale one too
    kept = [j for j in ran if last.get(j, want) == want]
    if ran and not kept:
        if any(r["job_id"] in ran and _landed(r["settle_json"]) and set(_whole(_changes(r["params_json"]))) <= set(want)
               for r in rows):
            return Verdict("already", "Part of that change was done before a later change from the same message "
                                      "replaced it, so it wasn't tried again. Nothing more was done now. If he still "
                                      "wants the rest, he can ask for it in a new message.")
        return Verdict("already", "That change didn't go through, and a later one from the same message took its "
                                  "place, so it wasn't tried again. Nothing was done now. If he still wants it, he can "
                                  "ask for it in a new message.")
    if ran:
        job = kept[-1]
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
    turned_down = [c for r, cs in zip(rows, asked) if r["state"] == "declined" for c in cs]
    wrote = [w for n, r in enumerate(rows) if r["undo_state"] != "undone"
             for w in _record(n, asked[n], r["settle_json"])]
    done = [(n, i, one) for n, r in enumerate(rows) if r["state"] == "executed" and r["undo_state"] != "undone"
            and (r["outcome"] or "done") in ("done", "landed_late")
            for i, c in enumerate(asked[n]) for one in _by_day(c)]

    seen: dict = {}                      # each read once in one call
    say: list[str] = []                  # the words of a refusal (_Say)

    def live(w: _Wrote) -> _Now | None:
        if (w.key, w.ident) not in seen:
            seen[w.key, w.ident] = _live(cc, w)
        return seen[w.key, w.ident]

    def on(w: _Wrote, now: _Now, x: str):
        if (w.key, w.ident, x) not in seen:
            seen[w.key, w.ident, x] = _on(cc, w, now, x)
        return seen[w.key, w.ident, x]

    def day(start) -> str:
        if isinstance(start, str):
            start = datetime.fromisoformat(start) if "T" in start else date.fromisoformat(start)
        return (start.astimezone(ZoneInfo(cc.tz)).date() if isinstance(start, datetime) else start).isoformat()

    def days_of(c: dict) -> set[str]:
        """The days an add asks for."""
        start = datetime.fromisoformat(c.get("start") or "")
        end = datetime.fromisoformat(c.get("end") or c["start"])
        if c["op"] == "add_series":                    # open-ended: up to the horizon
            first, every = start.date(), int(c.get("every") or 1)
            last = min(date.fromisoformat(c["until"]) if c.get("until") else date.max,
                       cc._today() + timedelta(days=effects.MAX_DAYS_AHEAD))
            wd = {ical.WEEKDAYS[x] for x in str(c.get("days") or "").split(",") if x} or {first.weekday()}
            run = (first + timedelta(days=n) for n in range((last - first).days + 1))
            return {d.isoformat() for d in run if d.weekday() in wd
                    and ((d - first).days + first.weekday()) // 7 % every == 0}
        first, last = cc._span(start, end) if "T" in c["start"] else (start.date(), end.date())     # the last one too
        return {(first + timedelta(days=n)).isoformat() for n in range((last - first).days + 1)}

    def shared(c: dict, w: _Wrote, now: _Now, before: str = "", but: Iterable[str] = ()) -> bool:
        """The new one and the series have a day in common, before the day the series ends."""
        its = asked[w.row][w.change]
        days = [x for x in sorted(days_of(c) - set(but)) if not before or x < before]
        own = days_of(its) if its["op"] == "add_series" else set(days)
        if any(on(w, now, x) for x in days if x in own):           # stops at the first shared day
            return True
        moved = [x for x in days if x not in own]                  # a day of it moved there: the list has it
        if w.key[0] == "family" or not moved:
            return any(on(w, now, x) for x in moved)
        try:
            got = cc._read("gmail", [date.fromisoformat(x) for x in moved])[0]
        except Refuse as e:
            raise _Unread from e
        return any(f.series == w.ident and f.first.isoformat() <= x <= f.last.isoformat() for f in got for x in moved)

    def instant(x: date | datetime | str, *, after: bool = False) -> datetime:
        """A time as an instant in his zone. A day is its midnight, or with `after` the next one."""
        if isinstance(x, str):
            x = datetime.fromisoformat(x) if "T" in x else date.fromisoformat(x)
        if not isinstance(x, datetime):
            return datetime.combine(x + timedelta(days=int(after)), time(), ZoneInfo(cc.tz))
        return x if x.tzinfo else x.replace(tzinfo=ZoneInfo(cc.tz))

    def span(x: dict) -> tuple[datetime, datetime]:
        """The time a change asks for, from its start to its end; an all-day end is its last day."""
        return instant(x["start"]), instant(x.get("end") or x["start"], after="T" not in x["start"])

    def moved(d: dict, now: _Now) -> tuple[datetime, datetime]:
        """Where a move puts the event: its new start and end, or with no end its new start and the length it has."""
        if d.get("end"):
            return span(d)
        if ("T" in d["start"]) != isinstance(now.start, datetime):
            say.append("Not started: it moves \u201c" + d["title"] + "\u201d between all day and a time of day "
                       "without saying when it ends, so it wasn't compared with what that message did. Hand it over "
                       "with its end. Nothing was done.")
            raise _Say
        start = instant(d["start"])
        return start, start + (instant(now.end) - instant(now.start))

    def overlaps(a: tuple[datetime, datetime], b: tuple[datetime, datetime]) -> bool:
        """Some of one is in the other: one that ends as the other starts is beside it, not over it."""
        return a[0] < b[1] and a[1] > b[0]

    def times(c: dict) -> list[tuple[datetime, datetime]]:
        """Each time an add asks for: for a series, every day of it at its time of day in his zone."""
        first, last = span(c)
        if c["op"] != "add_series":
            return [(first, last)]
        zone = ZoneInfo(cc.tz)
        at = first.astimezone(zone).time()
        return [(s, s + (last - first)) for s in (datetime.combine(date.fromisoformat(x), at, zone)
                                                  for x in sorted(days_of(c)))]

    def over(d: dict, now: _Now, c: dict) -> bool:
        """The move puts the event over some of the add's time."""
        to = moved(d, now)
        return any(overlaps(to, x) for x in times(c))

    def deals(d: dict, w: _Wrote, now: _Now, c: dict) -> bool:
        """Another part of the same request moves or takes off the event as it stands. Not one taken off at the start
        the new one has: the add would find it still there and add nothing, and he'd have neither. A series is dealt
        with by its end, up to which it stays, or for a single new event by one day of it."""
        if d["calendar"] != w.key[0] or d["op"] not in (*_TAKES_OFF, "move") or not fit(
                d["title"], now.title if c["op"] == "move" else c["title"]):
            return False
        if d["op"] == "move" and d.get("start") and (c.get("start") or c["op"] == "add_series") and over(d, now, c):
            return False                       # moved onto the add's time, or over part of it: two there
        if d["op"] == "end_series":
            its = set(str(asked[w.row][w.change].get("days") or "").split(","))
            return now.series and (not d.get("days") or bool(its & set(d["days"].split(",")))) and not shared(
                c, w, now, d.get("dates") or "")
        if now.series and c["op"] == "add_series":
            return False
        days = [x for x in str(d.get("dates") or "").split(",") if x]
        if now.series and shared(c, w, now, but=days):
            return False
        starts = [on(w, now, x) for x in days] if now.series else [now.start] if day(now.start) in days else []
        return any(x and ("move" in (d["op"], c["op"]) or _instant(x.isoformat()) != _instant(c["start"]))
                   for x in starts)

    def standing(c: dict, since: int = 0) -> list[tuple[_Wrote, _Now]]:
        """What this message put on that calendar, from its change number `since` on, that fits and is there now."""
        out = []
        for w in wrote:
            if not w.off and w.row >= since and w.key[0] == c["calendar"] and not any(
                    x.off and x.sure and _covers(x, w) and (not x.ends or c["op"] == "end_series")
                    for x in wrote if x.row > w.row):
                now = live(w)
                if now is not None and (fit(c["title"], now.title) or c["op"] in _PUTS and fit(now.title, c["title"])):
                    out.append((w, now))
        return out

    def in_request(w: _Wrote) -> bool:
        """This request asks for that event itself, by any change that put it where it is."""
        return any(form(asked[x.row][x.change]) in want for x in wrote if not x.off and x.key == w.key)

    def comes_off(c: dict, w: _Wrote, now: _Now, last: int) -> bool:
        """The removal is of this event, put there since. Not when the same request asks for the event as well: that
        is the whole of a swap said again. What can't be read is tried, never called done."""
        if in_request(w) and (not now.series or c["op"] == "end_series" or w.row == last):
            return False
        try:
            return now.series if c["op"] == "end_series" else on(w, now, c["dates"]) is not None
        except _Unread:
            return True

    def wanted(c: dict) -> bool:
        """All the removal would find is a single event this message added, which the same request asks for: taken off
        while its add is done already, he'd have neither. One of his own of that name goes on, and he's asked."""
        ours = {w.key[1] for w, now in standing(c) if not now.series and on(w, now, c["dates"]) and any(
            x.key == w.key and form(asked[x.row][x.change]) in want and asked[x.row][x.change]["op"] in _ADDS
            and placed(asked[x.row][x.change], now) for x in wrote)} if c["op"] == "remove" else set()
        try:
            return bool(ours) and not any(fit(c["title"], f.title) and f.series not in ours and not _mirror(f)
                                          and f.first.isoformat() <= c["dates"] <= f.last.isoformat()
                                          for f in cc._read(c["calendar"], [date.fromisoformat(c["dates"])])[0])
        except Refuse as e:
            raise _Unread from e

    def beside(c: dict, w: _Wrote, now: _Now) -> bool:
        """The new one would be a second of it. Not beside a series this message ended, or took a day off, when that
        leaves nothing on the new one's day."""
        cut = [x for x in wrote if x.off and x.row > w.row and x.key[:2] == w.key[:2]]
        ends = [asked[x.row][x.change]["dates"] for x in cut if x.ends]
        return not (now.series and (ends or cut and c["op"] == "add") and not shared(c, w, now, min(ends, default="")))

    def spans(w: _Wrote, now: _Now, c: dict) -> list[tuple[datetime, datetime]]:
        """When that event is on the calendar now. For a series, its times on the days `c` asks for and the one after,
        a day moved there by hand too."""
        if not now.series:
            return [(instant(now.start), instant(now.end))]
        days = [date.fromisoformat(x) for x in sorted(days_of(c))]
        days.append(days[-1] + timedelta(days=1))
        try:
            got = _family(cc, w, now.raw, days[0], days[-1]) if w.key[0] == "family" else [
                f for f in cc._read("gmail", days)[0] if f.series == w.ident]
        except (Refuse, ical.Unreadable) as e:
            raise _Unread from e
        return [(instant(f.start), instant(f.end)) for f in got]

    def both_asked(c: dict, w: _Wrote, now: _Now) -> bool:
        """He asks for the new one and that one side by side: not when the request also ends that one, or moves it
        over the new one's time (that move done already or not), or when it stands over that time now and no add of
        the request asks for it there."""
        if not in_request(w) or any(
                d["op"] == "move" and d.get("start") and d["calendar"] == w.key[0] and fit(d["title"], now.title)
                and over(d, now, c) for d in params["changes"]) or now.series and any(
                d["op"] == "end_series" and d["calendar"] == c["calendar"] and fit(d["title"], now.title)
                for d in params["changes"]):
            return False
        its = [asked[x.row][x.change] for x in wrote if not x.off and x.key == w.key]
        there = {t for a in its if a["op"] in _ADDS and form(a) in want for t in times(a)}
        return not any(t not in there and overlaps(t, x) for t in spans(w, now, c) for x in times(c))

    def lands_on(c: dict, w: _Wrote, now: _Now, left: list[dict]) -> bool:
        """The move puts another event over one this message added, by mistake for that move, and no other part takes
        that one away. Only for a second of the same: both moved there, or two whose names tell them apart, are his to
        ask for. Not when it's that one the move is of, or there is no other on the day it names: the normal path says
        so."""
        if not (c.get("dates") and c.get("start") and c.get("end")) or not any(
                x.key == w.key and not x.off and asked[x.row][x.change]["op"] in _ADDS for x in wrote) or not any(
                overlaps(t, span(c)) for t in spans(w, now, c)) or on(w, now, c["dates"]) or any(
                deals(d, w, now, c) for d in left if d is not c):
            return False
        try:
            return any(fit(c["title"], f.title) and (fit(now.title, f.title) or fit(f.title, now.title))
                       and f.series != w.key[1] and f.first.isoformat() <= c["dates"] <= f.last.isoformat()
                       for f in cc._read(c["calendar"], [date.fromisoformat(c["dates"])])[0])
        except Refuse as e:
            raise _Unread from e

    def swap(a: dict, b: dict) -> bool:
        """One takes off what the other puts in its place: on one calendar, or on the other when nothing goes there."""
        off, new = (a, b) if a["op"] in _TAKES_OFF else (b, a)

        def like(x: dict) -> bool:
            return x["op"] in _PUTS and bool(fit(off["title"], x["title"]) or fit(x["title"], off["title"]))
        return off["op"] in _TAKES_OFF and like(new) and (off["calendar"] == new["calendar"] or not any(
            like(x) and x["calendar"] == off["calendar"] for x in params["changes"]))

    def placed(c: dict, now: _Now | None) -> bool:
        """It is there, at the start and length asked."""
        if now is None or now.series or not c.get("start"):
            return now is not None
        if "T" not in c["start"]:
            return cc._span(now.start, now.end) == (date.fromisoformat(c["start"]),
                                                    date.fromisoformat(c.get("end") or c["start"]))
        return isinstance(now.start, datetime) and _instant(now.start.isoformat()) == _instant(c["start"]) and (
            not c.get("end") or _instant(now.end.isoformat()) == _instant(c["end"]))

    def put(c: dict) -> list[_Now]:
        """What an earlier change put there for this one, as it is now. For a move that is the event it was of, first
        in its record, never the copies that follow it."""
        held, first = _held(c, his), {}
        for w in wrote:
            first.setdefault((w.row, w.change), w)
        return [now for w in wrote if not w.off and _done(asked[w.row][w.change]) in held
                and (c["op"] in _ADDS or w is first[w.row, w.change]) for now in [live(w)] if now is not None]

    def gone(c: dict) -> bool:
        """That isn't there, where this one asks, any more."""
        return not any(placed(c, now) for now in put(c))

    def stands(c: dict) -> bool:
        """Done from this message, which hasn't changed that event again since. A removal is done again only for an
        event the message itself has put there since."""
        forms = _held(c, his)
        last = max(((n, i) for n, i, one in done if _done(one) in forms), default=None)
        if last is None:
            return False
        if c["op"] in _TAKES_OFF:
            return not any(comes_off(c, w, now, last[0]) for w, now in standing(c, last[0]))
        mine = [w for w in wrote if (w.row, w.change) == last]
        return bool(mine) and not any(_covers(x, w) and (x.off or c["op"] not in _ADDS)
                                      for w in mine for x in wrote if x.row > w.row)

    try:
        left, notes = [], []
        lost, cut = [], []                     # halves not done, or cut short
        for c in params["changes"]:
            if any(t["calendar"] == c["calendar"] and (t["op"] in _TAKES_OFF) == (c["op"] in _TAKES_OFF)
                   and (fit(c["title"], t["title"]) or fit(t["title"], c["title"])) for t in turned_down):
                notes.append(f"Not done: {_named(c, [])}. He turned down a card about that from this message, so it "
                             "needs his word in a new one.")
                lost.append(c)
                continue
            days = _by_day(c)
            if c["op"] in _PUTS and stands(c) and gone(c):          # done once, but not where it asks any more
                notes.append(f"Not done: {_named(c, [])}. That message " + ("moved" if c["op"] == "move" else "added")
                             + " it before, and it was " + ("moved since" if put(c) else "taken off since")
                             + ", so putting it back is a change of its own.")
                lost.append(c)
                continue
            todo = [one for one in days if not stands(one)]
            keep = [one for one in todo if not wanted(one)]
            if keep:
                left.append(c if len(keep) == len(days) else {**c, "dates": ",".join(x["dates"] for x in keep)})
                if len(keep) < len(days):
                    cut.append(left[-1])
            elif todo and c["op"] in _TAKES_OFF:
                cut.append(c)
            if len(todo) < len(days):
                notes.append(f"Already done from that message, so not done again: {_named(c, todo)}.")
            if len(keep) < len(todo):
                notes.append(f"Not done: {_named({**c, 'dates': ','.join(x['dates'] for x in todo)}, keep)}. The one "
                             "there is the one this asks for.")
        # One half of a swap never goes without the other: he'd have neither, or two.
        for half in lost:                      # grows as others stop
            for c in [x for x in left if swap(half, x)]:
                left.remove(c)
                lost.append(c)
                notes.append(f"Not done either: {_named(c, [])}, as the other half of that swap isn't. If he wants "
                             "this alone, hand it over by itself.")
        if any(swap(c, x) for c in cut for x in left if x is not c):
            return Verdict("refused", "Not started: part of one swap in it is done already or is the one there, and "
                                      "part isn't, so the rest alone could leave two or none. Hand over what's left "
                                      "of it as a change of its own. Nothing was done.")
        if not left:
            return already("he turned down its card" if all("turned down" in x for x in notes) else
                           "nothing in it is left to do", " " + " ".join(notes))
        # An add beside an event this message put there itself would leave two, and so would another moved onto it.
        for c in left:
            for w, now in standing(c) if c["op"] in _PUTS else ():
                if c["op"] == "move":
                    if lands_on(c, w, now, left):
                        return Verdict("refused", (
                            f"Not started: that message already put \u201c{now.title}\u201d on the calendar at that "
                            "time, and this would move another one onto it. Hand over the removal of the one it put "
                            "there together with the move. If he wants both there, that takes a new message from him. "
                            "Nothing was done."))
                    continue
                if both_asked(c, w, now) or any(deals(d, w, now, c) for d in left) or not beside(c, w, now):
                    continue
                return Verdict("refused", (
                    f"Not started: that message already put \u201c{c['title']}\u201d on the calendar, and this would "
                    "add a second one. To change its day, time or end, hand over a move of it. For anything else, hand "
                    "over its removal (or the end of its series), then the new one once that's done. If he wants both, "
                    "hand over both together. Nothing more was done."))
    except _Say:
        return Verdict("refused", say[-1])
    except _Unread:
        return busy("I couldn't read that calendar just now")
    except (Refuse, KeyError, ValueError, TypeError, AttributeError, IndexError, OverflowError):
        return Verdict("refused", "Not started: a day, time or field of that change isn't one I can place, so it "
                                  "wasn't compared with what that message did. Nothing was done.")
    return Verdict(left=left, notes=notes, lead=lead if states[lead] in REOPENS else None)


def _mirror(f) -> bool:
    """The one sync's own block on Gmail for a Family event, whatever its name: never one of his by that name."""
    private = (f.raw.get("extendedProperties") or {}).get("private") if isinstance(f.raw, dict) else None
    return isinstance(private, dict) and private.get("harness") == "onesync"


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

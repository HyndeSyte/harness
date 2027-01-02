"""A calendar change he typed on his site: his signed tap on the exact change is what does it (site_taps.py).

Typed words prove nothing: the change Cain hands over for them always waits on a card (runner, the "site" flag). The
card goes to the link with its id and the strings his page shows; his device signs the id, his answer and a digest of
the strings. This kind finds the open card by that id and takes the tap as a tap in Discord is taken, once. The card
in Discord stays and closes when either is used. A fresh card (the event changed) has a new id.

What always holds:
- this App alone builds the lines, from the plan of every write it would make. The id ends in a mark of that plan, the
  change and the versions of its events (_mark), so his device signs lines and plan together, and the run makes no
  write that isn't in the plan (calendar_change._drifted);
- a write, a field or a copy with no line of its own: no button on his site (_covered);
- one change to a card, and one day of it: a day of a repeat is bound to its series and its original start. Anything
  wider is answered in Discord (_one_day);
- what came of a card is looked up before a tap's age or a second use (Change.came): those stop only a first write.

What came of it (`end`) goes to his site with the App's own message about it, and so does Undo (kind "undo"). Always:
- Undo is a card like the first: this App builds its lines from the undo record, its result first, and his device signs
  them with the mark of the change it undoes;
- it is offered only when the whole change went through and each write of it puts back an event just as the card showed
  it, on the version it showed (undoable). A change that can't be shown so has none;
- the event and every copy are read before anything is written, and unless all are as the change left them, none is;
- it works once: the choice and the change's undo_state are each used in one compare-and-set, so his site, the button in
  Discord and his words to Cain come to one undo, and a tap is told what came of it, however late (Undo.came);
- every word on a change he tapped yes to reaches his site, the newest one standing, whatever restarted since.
"""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone

from . import approvals, choices, commands, effects, handover, render, site_guard
from .site_days import _line
from .site_taps import Offer, Tap, Word, digest

KIND = "change"
ANSWERS = {"do": "approve", "not": "decline"}
LINE = "you tapped Do it on your site: "              # and the change itself, as its card says it (_named)
GONE = "That tap wasn't taken: that card isn't open any more. A newer card under your message is the one to tap."
NOT_DONE = "That tap didn't go through and nothing changed. The card is still open."
FAILED = ("That change didn't go through as asked, or your calendar doesn't show it. What came of it is said under your "
          "message, and nothing is written again by itself.")
NOT_FIRST = "That tap wasn't taken: another tap on this card was being looked at, and it didn't go through."
ENDED = "Nothing was written from that card. The newest word on it is in Discord."     # a newer card, or already as asked
CHECKING = ("sending", "settling", "unverified", "lapsed")     # calendar_changes: written or being written, still read for
HELD = "Not taken: that card is being answered from his site right now. Nothing more was done."
UNSIGNED = ("Not taken: on his site this card is answered only with Do it or Not now under his message, which his "
            "device signs. The card in Discord works as ever. Nothing changed.")
UNDO = "undo"
UNDO_CHOICE = "calendar_change_undo"
UNDO_BY = "site_change_undo_by:"          # + an Undo button's nonce: its tap asked for the undo
UNDO_LINE = "you tapped Undo on your site: "
UNDO_GONE = "That Undo wasn't taken: it was already used, or it isn't open any more. Nothing more was changed."
UNDO_NOT_DONE = "That Undo didn't go through and nothing changed. It is still open."
UNDO_NOT_BEGUN = "That Undo didn't start, so nothing changed. Say \"undo that\" to Cain in Discord to ask for it again."
UNDO_UNSURE = ("It isn't certain whether that Undo went through. Your calendar shows how it is now, and "
               "nothing is undone again by itself.")
UNDO_FAILED = ("That Undo didn't go through. What came of it is said under your message, and nothing is written again by "
               "itself.")
UNDO_STOPPED = "Changes are stopped, so nothing was undone. Undo is still open for when they are turned back on."
UNDO_UNSIGNED = ("Not taken: on his site Undo works only under what came of his change, where his device signs it. Undo in "
                 "Discord works as ever. Nothing changed.")
UNDO_FOR = ("If all of it goes through and can be put back, you can undo it from the receipt for 7 days, unless the event "
            "has changed since.")
CAIN_UNDOES = ("Say \"undo that\" to Cain in Discord to take back what was written. If that could be another change, "
               "you're asked which.")
NO_UNDO = ("It can't be undone on your site: only one change to one event, written just as its card showed, can be. "
           + CAIN_UNDOES)
NO_UNDO_PART = "It can't be undone on your site: not all of it went through. " + CAIN_UNDOES
END_LONG = "What came of this change is too long to show here. It is on the App's message in Discord."
END_UNSAID = "What came of this change can't be shown here. It is on the App's message in Discord."
END_LATE = ("What came of the change you typed on your site is on the App's own message about it in Discord. It couldn't be "
            "given to your site then.")
CHANGE_WAS = "The change was: "
IN_DISCORD = "Its buttons are on this message in Discord."
END_MAX = 3000                    # characters of one entry his page takes (surface/shared/talk.ts ENTRY_TEXT_MAX)


def typed_on_site(ledger, job_id: str) -> bool:
    """Whether a request, or the message it is a part of, was typed on his site."""
    try:
        return any("site" in json.loads(ledger.get_meta(f"job_flags:{j}") or "[]")
                   for j in {job_id, ledger.get_meta(f"job_parent:{job_id}") or job_id})
    except ValueError:
        return True                              # unreadable: the careful way


def _open(db, nonce: str, now: datetime):
    """A calendar change's approval with its proposal, or None."""
    a = db.execute("SELECT a.nonce, a.message_id, a.expires_at, a.consumed_at, a.consumed_update_id, a.outcome, "
                   "p.id, p.params_json, p.state, p.effect_type, p.job_id FROM approvals a JOIN proposals p ON p.id=a.proposal_id "
                   "WHERE a.nonce=?", (nonce,)).fetchone()
    if a is None or a["effect_type"] != effects.CALENDAR_CHANGE:
        return None
    return a


def _live(a, now: datetime) -> bool:
    return a is not None and a["consumed_at"] is None and a["message_id"] is not None and a["state"] == "proposed" \
        and datetime.fromisoformat(a["expires_at"]) > now


class Unshown(Exception):
    """A change has something his site can't show him whole: no offer there, and the card in Discord says so.
    It carries one of WHY's keys, never words of its own: nothing of a change or an error is written into a card."""


WHY = {
    "time": "a time that can't be read",
    "zone": "a time with no zone",
    "detail": "a detail your site can't show yet",
    "event": "the event it is for, which can't be read",
    "wide": "more than one day in it",
    "copy": "something it would write that isn't in the lines above",
    "long": "more in it than your site can show at once",
    "part": "a part that would be left as it is",
    "mark": "a quote mark or a hidden mark in a title or a place",
}
GUESTS = "Other people are invited to this one. I can help you write to them."      # his site changes none of these
LINES_MAX, LINE_MAX = 40, 600      # what Cain's link takes of a card (surface/shared/talk.ts offerOf; a test ties them)


def unshown_line(key=None) -> str:
    """The card's line for it: the App's own fixed words, picked by one of WHY's keys (anything else: the plainest)."""
    if key == "guests":
        return GUESTS
    return (f"On your site this card can't be answered: it has {WHY.get(key if isinstance(key, str) else None, WHY['detail'])}. "
            "Its buttons here in Discord work as ever.")


def _why(e: Unshown) -> str:
    """Which of WHY's keys it carries; whatever else it holds is never read out."""
    key = e.args[0] if e.args else None
    return key if isinstance(key, str) and key in {*WHY, "guests"} else "detail"


# Every field of a change the writer may read (effects._CHANGE_KEYS and "kind", "every"). One not here: Unshown.
FIELDS = ("op", "title", "calendar", "dates", "start", "end", "days", "until", "every", "kind", "location")
# The fields each kind of change is said in plain words with (_one), beside its title, calendar and place. Any other
# field is shown as it is written, never dropped; so is a kind of change not here.
SAID = {"move": {"dates", "start", "end"}, "remove": {"dates"}, "add": {"start", "end"},
        "add_series": {"start", "end", "days", "every"}}
_DAYS = {"MO": "Monday", "TU": "Tuesday", "WE": "Wednesday", "TH": "Thursday", "FR": "Friday", "SA": "Saturday",
         "SU": "Sunday"}
# What a card's lines always hold (one that can't: Unshown, and the card is answered in Discord):
# - a length is time that passes, never one hour of the clock less another: on a clock-change night the two differ;
# - an hour that comes twice that night says which one it is, and two such hours are never taken for the same;
# - every move, removal and end of a repeat has an event found for it, and a removal one for each of its days;
# - a move is of one day, and its line, or the one event's line under it, leaves no doubt which event goes where;
# - two events on one calendar are never said as one, nor one day of a repeat together with an event of its own;
# - each line is of a part that will be written, and each part has its line (Preview.whole);
# - a title or a place is shown as it is, or not at all: one with a quote mark of its own could read as more of the card,
#   and one with a mark that can't be seen could pass for another (_plain).
_NUMBERS = ("no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve")
HEAD = "Change your calendar? "            # how a change card's first line starts (render.change_card)


def _when(text, tz) -> date | datetime:
    """A day as it is; a time in his home time. Unshown when it can't be read, or has no zone."""
    text = str(text)
    try:
        at = datetime.fromisoformat(text) if "T" in text else date.fromisoformat(text)
    except ValueError:
        raise Unshown("time") from None
    if not isinstance(at, datetime):
        return at
    if at.utcoffset() is None:
        raise Unshown("zone")
    return at.astimezone(tz)


def _and(words: list[str]) -> str:
    return " and ".join([", ".join(words[:-1]), words[-1]]) if len(words) > 1 else "".join(words)


def _day(at, today: date) -> str:
    """Tuesday, Jan 5; with the year when it isn't this one."""
    return f"{at:%A}, {at:%b} {at.day}" + (f", {at.year}" if at.year != today.year else "")


def _twice(at) -> bool:
    """Whether its hour comes twice that night, when the clocks go back."""
    return at.replace(fold=0).utcoffset() != at.replace(fold=1).utcoffset()


def _hour(at) -> str:
    """3:00 PM; 1:30 AM EDT when that hour comes twice."""
    if not isinstance(at, datetime):
        return "all day"
    return f"{at.hour % 12 or 12}:{at:%M}" + (f":{at:%S}" if at.second else "") + (" AM" if at.hour < 12 else " PM") \
        + (f" {at:%Z}" if _twice(at) else "")


_QUOTES = '"\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033\u2036\uff02'
_UNSEEN = "\u034f\u115f\u1160\u2800\u3164\uffa0"          # drawn as nothing, though no control or format character


def _plain(text) -> str:
    """A title or a place on one line, every other character its own. Unshown when it has one that would end its quotes
    or that can't be seen (the joiner inside an emoji aside)."""
    line = " ".join(str(text).split())
    if any(x in _QUOTES or x in _UNSEEN or x != "\u200d" and unicodedata.category(x) in ("Cc", "Cf", "Cs") for x in line):
        raise Unshown("mark")
    return line


def _hours(a, b) -> str:
    """2:00 to 3:00 PM; 11:30 AM to 12:30 PM."""
    a, b = _hour(a), _hour(b)
    return f"{a[:-3] if a[-3:] == b[-3:] and a[-1] == 'M' else a} to {b}"


def _long(minutes: int, days: bool = False) -> str:
    """one hour; one hour 30 minutes; 45 minutes; two days."""
    def some(n: int, unit: str) -> str:
        return f"{_NUMBERS[n] if n < len(_NUMBERS) else n} {unit}{'s' * (n != 1)}"
    if days:
        return some(minutes, "day")
    hours, rest = divmod(minutes, 60)
    return " ".join(([some(hours, "hour")] if hours else [])
                    + ([f"{rest} minute{'s' * (rest != 1)}"] if rest or not hours else []))


def _span(start, end, whole: int) -> tuple[int, bool]:
    """How long it is: minutes that pass, or whole days (`whole`: 1 when its last day is `end` itself). Unshown when
    the two aren't alike, or it ends before it starts."""
    if isinstance(start, datetime) != isinstance(end, datetime):
        raise Unshown("time")
    timed = isinstance(start, datetime)
    n = int((end.astimezone(timezone.utc) - start.astimezone(timezone.utc)).total_seconds() // 60) if timed \
        else (end - start).days + whole
    if n < 0:
        raise Unshown("time")
    return n, not timed


def _on(calendars: list[str]) -> str:
    names = [c.capitalize() for c in dict.fromkeys(calendars)]
    return f"{_and(names)} calendar{'s' * (len(names) != 1)}."


def _times(b: dict, tz) -> tuple:
    """When a bound event starts and ends, as his card found it; a whole day's end is the day after its last. Unshown
    when either isn't known."""
    shown = b.get("print") or {}
    if not (b.get("start") and shown.get("end")):
        raise Unshown("event")
    start, end = _when(b["start"], tz), _when(shown["end"], tz)
    _span(start, end, 0)
    return start, end


def _moment(at) -> date | datetime:
    """A time to compare by: in one zone, two times an hour apart can read the same (_twice)."""
    return at.astimezone(timezone.utc) if isinstance(at, datetime) else at


def _moments(b: dict, tz) -> tuple:
    return tuple(_moment(t) for t in _times(b, tz))


def _at(start, end, today: date) -> str:
    """Tuesday, Jan 5, 2:00 to 3:00 PM; Tuesday, Jan 5 to Saturday, Jan 9, all day (`end`: the day after its last)."""
    if not isinstance(start, datetime):
        last = end - timedelta(days=1)
        return _day(start, today) + (f" to {_day(last, today)}" if last > start else "") + ", all day"
    if start.date() == end.date():
        return f"{_day(start, today)}, {_hours(start, end)}"
    return f"{_day(start, today)}, {_hour(start)} to {_day(end, today)}, {_hour(end)}"


def _place(b: dict) -> str:
    return str((b.get("print") or {}).get("location") or "")


def _written(c: dict, tz) -> list[str]:
    """The change's times as they were written, when that was in another zone than his home's then."""
    out = []
    for k, name in (("start", "Its start"), ("end", "Its end")):
        if "T" in str(c.get(k) or ""):
            at = datetime.fromisoformat(c[k])
            if at.utcoffset() != _when(c[k], tz).utcoffset():
                out.append(f"{name} was written as {at:%b} {at.day}, {at:%H:%M} UTC{at:%z}; the hours here are your time.")
    return out


def _mine(c: dict, days: list[date], bound: list[dict], tz) -> list[dict]:
    """The bound events a move or a removal can say itself: named as the change names them, all at the same hours and
    place, all days of a repeat or none, on just its days and its calendar (a copy on the other too). [] when that
    isn't so, or when several each run past their day: each is then a line of its own (_event)."""
    mine = [b for b in bound if b.get("op") == c.get("op") and b.get("title") == c.get("title") and b.get("start")
            and _day_of(_when(b["start"], tz)) in days]
    on: dict[str, list[date]] = {}
    for b in mine:
        on.setdefault(str(b.get("calendar")), []).append(_day_of(_when(b["start"], tz)))
    if not mine or c.get("calendar") not in on or any(sorted(x) != days for x in on.values()):
        return []
    times = [_times(b, tz) for b in mine]
    alike = len({(_hour(a), _hour(z), (_day_of(z) - _day_of(a)).days) for a, z in times}) == 1 \
        and len({_of_repeat([b]) for b in mine}) == 1 \
        and len({_place(b) for b in mine} - {""}) < 2 and (len(days) == 1 or _one_day_long(*times[0]))
    return mine if alike else []


def _one_day_long(start, end) -> bool:
    return _day_of(end) == _day_of(start) + timedelta(days=not isinstance(start, datetime))


def _day_of(at) -> date:
    return at.date() if isinstance(at, datetime) else at


def _one(c: dict, tz, today: date, bound: list[dict] = ()) -> tuple[str, list[dict]]:
    """One change, every field of it, in plain words; and which of the `bound` events it says with it."""
    odd = sorted(str(k) for k in c if k not in FIELDS) + sorted(k for k in FIELDS if not isinstance(c.get(k, ""), str))
    if odd or c.get("until"):      # an end date isn't offered on his site for now: he answers that card in Discord
        raise Unshown("detail")
    op, says = c.get("op"), SAID.get(c.get("op"))
    if says is None:
        return "As written: " + "; ".join(f"{k} {_plain(c[k])}" for k in FIELDS if c.get(k)) + ".", []
    name = f'"{_plain(c.get("title"))}"'
    try:
        days = sorted(date.fromisoformat(x) for x in str(c.get("dates") or "").split(",") if x)
    except ValueError:
        raise Unshown("time") from None
    if op == "move" and len(days) != 1:      # one time can't be said of several days
        raise Unshown("detail")
    on = _and([_day(d, today) for d in days])
    mine = _mine(c, days, list(bound), tz) if op in ("move", "remove") else []
    was, ended = _times(mine[0], tz) if mine else (None, None)
    more: list[str] = []
    if "start" in says:
        start, end = _when(c.get("start"), tz), _when(c.get("end"), tz)
        n, whole = _span(start, end, 1)
        long, same_day = _long(n, whole), _day_of(start) == _day_of(end)
        hours = "all day" if whole else _hours(start, end)
    if op == "move":
        there, stays = _day(start, today), [_day_of(start)] == days
        if was is None:
            text = f"Move {name} on {on} to {'' if stays else there + ', '}{_hour(start)}."
        elif stays:
            text = f"Move {name} on {on}, from " + (
                _hours(was, start) if isinstance(was, datetime) and not whole else f"{_hour(was)} to {_hour(start)}") + "."
        else:
            text = f"Move {name} from {on}, {_hour(was)} to {there}, {_hour(start)}."
        before = _long(*_span(was, ended, 0)) if mine else ""
        more.append(long.capitalize() + (", as before." if before == long else f", was {before}." if before else "."))
    elif op == "remove":
        text = f"Take {name} off " + (on if not mine else _at(was, ended, today) if len(days) == 1 else
                                      f"{on}, {_hours(was, ended) if isinstance(was, datetime) else 'all day'}") + "."
    elif op == "add":
        text = f"Add {name} on {_day(start, today)}, {hours}." if same_day else (
            f"Add {name} from {_day(start, today)}" + ("" if whole else f", {_hour(start)}")
            + f" to {_day(end, today)}, {_hour(end)}.")
    else:
        if not whole and (start.utcoffset() != end.utcoffset() or _twice(start) or _twice(end)):
            raise Unshown("time")                 # it starts or ends on a clock-change night: later ones have other hours
        every = c.get("every") or "1"
        text = (f"Add {name} every {'week' if every == '1' else every + ' weeks'} on "
                f"{_and([_DAYS.get(d, d) for d in c['days'].split(',')])}, {hours}, from {_day(start, today)} on, "
                "with no end date.")
        nights = (_day_of(end) - _day_of(start)).days
        more += [] if same_day else [f"{long.capitalize()} each time." if whole else
                                     f"It ends {'the next day' if nights == 1 else f'{nights} days later'}."]
    more += [_REST.format("that day" if len(days) == 1 else "those days")] if _of_repeat(mine) else []
    more += [f"At {_plain(c['location'])}."] if c.get("location") else []
    more += [f"It is at {_plain(x)}." for x in sorted({_place(b) for b in mine} - {""})]
    more += _written(c, tz)
    left = [k for k in FIELDS if c.get(k) and k not in says | {"op", "title", "calendar", "location"}]
    more += ["As written: " + "; ".join(f"{k} {_plain(c[k])}" for k in left) + "."] if left else []
    calendars = [str(c.get("calendar"))] + [str(b.get("calendar")) for b in mine]
    return " ".join([text, _on(calendars), *more]), mine


_REST = "Only {}; the rest of the repeat stays."


def _of_repeat(bound: list[dict]) -> bool:
    """Whether any is one day of a repeat, whatever he called it."""
    return any(b.get("scope") == "occurrence" for b in bound)


def _event(b: dict, calendars: list[str], tz, today: date) -> str:
    return (f'The event as it is now: "{_plain(b.get("title"))}", {_at(*_times(b, tz), today)}. {_on(calendars)}'
            + (f" {_REST.format('that day')}" if _of_repeat([b]) else "") + (f" It is at {_plain(_place(b))}." if _place(b) else ""))


# What an event is bound as (calendar_change._bound_of), for a change that goes by another name.
_BOUND_AS = {"remove_runs": "remove", "end_series": "end"}


def _found(c: dict, bound: list[dict], tz) -> bool:
    """Whether a change has its events: one at least, and for a removal one on each of its days. One with hours is on
    the day it starts, whatever day it ends; one of whole days is on each of them."""
    spans = [(_day_of(a), _day_of(a) if isinstance(a, datetime) else z - timedelta(days=1)) for a, z in
             (_times(b, tz) for b in bound)]
    return bool(spans) and (c["op"] != "remove" or all(
        any(a <= date.fromisoformat(d) <= z for a, z in spans) for d in c["dates"].split(",") if d))


def said(changes: list[dict], bound: list[dict], tz, today: date) -> list[str]:
    """All a card's write rests on, in plain words: each change with every field of it, and each event it is bound to,
    in the change's own line or in one of its own. Unshown when it can't all be shown, when no event was found for a
    change of one, or when it isn't sure which. The end of a repeat is always that: its series is kept with no hours."""
    alike = [(c.get("op"), c.get("title"), c.get("dates")) for c in changes]
    out, left, bare = [], list(bound), []
    for i, (c, key) in enumerate(zip(changes, alike)):
        # An event says which change it is for; one that doesn't is taken by its name, or when there is only one change.
        its = [b for b in left if b.get("op") == _BOUND_AS.get(c.get("op"), c.get("op")) and (
            b["change"] == i if b.get("change") is not None else len(changes) == 1 or b.get("title") == c.get("title"))]
        line, mine = _one(c, tz, today, its if alike.count(key) == 1 else [])
        out.append(line)
        left = [b for b in left if not any(b is m for m in mine)]
        if c.get("op") in ("move", "remove", *_BOUND_AS) and not mine:
            bare.append(c["op"])
            # A move is of one event and its copy on the other calendar: two on one calendar, and it isn't sure which.
            if not _found(c, its, tz) or c["op"] == "move" and len({b.get("calendar") for b in its}) < len(its):
                raise Unshown("event")
    if bare.count("move") > 1:                   # their events stand in lines under them: which goes where isn't said
        raise Unshown("event")
    # Two he can't tell apart, each looked at on its own calendar: paired with a copy, one of them would read as another.
    own = [_event(b, [str(b.get("calendar"))], tz, today) for b in bound]
    if len(set(own)) != len(own):
        raise Unshown("event")
    # An event and its copy on the other calendar are one line; two on one calendar never are.
    rest: list[tuple[tuple, list[dict]]] = []
    for b in left:
        key = (b.get("change"), b.get("op"), b.get("scope"), b.get("title"), *_moments(b, tz), _place(b))
        same = next((bs for k, bs in rest if k == key and all(x.get("calendar") != b.get("calendar") for x in bs)), None)
        if same is None:
            rest.append((key, [b]))
        else:
            same.append(b)
    out += [_event(bs[0], [str(b.get("calendar")) for b in bs], tz, today) for _, bs in rest]
    if len(set(out)) != len(out):                # nor two changes
        raise Unshown("event")
    return out


def plan_of(parts) -> list[dict]:
    """Every write a change would make, as this App would build it: what it does, to which event on which calendar and
    day, and what it writes there. No version (those are with the bound events) and nothing that differs by read."""
    return [{**{k: v for k, v in s.spec.items() if k not in ("found", "key", "c", "ended")},
             **({"c": {k: v for k, v in s.spec["c"].items() if k != "anyway"}} if "c" in s.spec else {}),
             "found": [[f["calendar"], f["series"], f["instance"]] for f in s.spec.get("found", [])]}
            for p in parts for s in p.steps]


def unlike(kept: dict, parts, skipped: bool) -> str:
    """How the run's writes differ from the plan his device signed, each counted; "" when they don't. Fewer are the
    same only for a part that is now as he asked for it, for an ended event's copy (its own step checks it), and when a
    Go ahead left parts out (`skipped`)."""
    def count(plan) -> Counter:
        return Counter(json.dumps(w, sort_keys=True) for w in plan)
    signed, now = count(kept["plan"]), count(plan_of(parts))
    if now - signed:
        return "it would now write something that card didn't say."
    there = [p for p in parts if p.already]
    fine = [[b.get("calendar"), b.get("series"), b.get("instance")] for b in
            [b for b in kept.get("bound") or [] if b.get("ended")] + [b for p in there for b in p.bound]]
    adds = [{k: v for k, v in p.change.items() if k != "anyway"} for p in there]
    gone = [json.loads(w) for w in signed - now]
    if skipped or all(w["found"] and all(x in fine for x in w["found"]) or "c" in w and w["c"] in adds for w in gone):
        return ""
    return "it wouldn't do all that card said any more."


# The writes his site may offer, by the change they are for, with all each may say (plan_of). Any other: no button.
WRITES = {"add": ({"gmail_add", "family_add"}, {"fn", "found", "c"}),
          "move": ({"gmail_move", "family_move"}, {"fn", "found", "start", "end"}),
          "remove": ({"gmail_remove", "family_remove_one", "family_remove_days"}, {"fn", "found"})}


def _one_day(changes: list[dict], bound: list[dict]) -> None:
    """Unshown when it is wider than one change on one day."""
    c = changes[0] if len(changes) == 1 else {}
    if c.get("op") not in WRITES or "," in str(c.get("dates")) or any(
            b.get("scope") not in ("event", "occurrence") for b in bound):
        raise Unshown("wide")
    if any(b["scope"] == "occurrence" and not (b.get("series") and b.get("recurrence")) for b in bound):
        raise Unshown("event")


def _covered(c: dict, kept: dict, tz) -> None:
    """Unshown when the plan has a write the lines don't say. The lines are made from the change and the bound events
    (said), so each write must be for one of those events, all of them, or be the very event the change adds."""
    plan, bound = kept.get("plan"), kept.get("bound") or []
    kinds, may = WRITES[c["op"]]
    if not isinstance(plan, list) or not all(w.get("fn") in kinds and set(w) <= may for w in plan):
        raise Unshown("copy")
    if c["op"] == "add":
        fine = [w.get("c") for w in plan] == [c] and plan[0]["fn"] == f"{c['calendar']}_add" and not plan[0]["found"]
    else:
        named = [[b.get("calendar"), b.get("series"), b.get("instance")] for b in bound]
        fine = bound and all(w["found"] for w in plan) and sorted((x for w in plan for x in w["found"]), key=str) == sorted(named, key=str) and all(
            w["fn"].startswith(f"{x[0]}_") for w in plan for x in w["found"]) and all(
            _moment(_when(w.get(k), tz)) == _moment(_when(c.get(k), tz)) for w in plan for k in ("start", "end") if c["op"] == "move")
    if not fine:
        raise Unshown("copy")


def _mark(changes: list[dict], kept: dict) -> str:
    """What the id of a card ends in: the change, the events it is bound to with their versions, and the plan."""
    return hashlib.sha256(json.dumps([changes, kept.get("bound"), kept.get("plan")], sort_keys=True).encode()).hexdigest()[:32]


def _parts(id: str) -> tuple[str, str]:
    """The card's own id and the mark."""
    m = re.fullmatch(r"(.+)-([0-9a-f]{32})", id)
    return (m[1], m[2]) if m else (id, "")


def card_lines(params: dict, seen, summary: list[str], tz, now: datetime) -> list[str]:
    """The lines (HTML-safe) of a card for a change typed on his site, the same in Discord and there. They stand in
    place of the App's own `summary` when that says no more than they do: a line for each change, no date with a
    warning of its own. Otherwise they come after it. `summary` alone when a change can't be shown, or a part of it
    won't be written: the card then says so (unshown_line) and is answered in Discord."""
    if seen is None or not seen.whole:
        return summary
    try:
        lines = said(params["changes"], seen.bound, tz, now.astimezone(tz).date())
    except Unshown:
        return summary
    # A calendar's own words are made safe for the chat; one that had to change is shown to his site as it is too (offer).
    lines = [render.family_text(render.defang(render.no_dashes(x))) for x in lines]
    more = len(summary) != len(params["changes"]) or any(c.get("op") not in SAID for c in params["changes"]) or seen.dated or seen.loose
    lines = (summary + lines if more else lines) + _follows(params["changes"], seen.bound)
    try:
        _one_day(params["changes"], seen.bound)
    except Unshown:
        return lines                                  # no Undo of those from his site
    return lines + ([UNDO_FOR] if seen.plan else [])


def _follows(changes: list[dict], bound: list[dict]) -> list[str]:
    """What the standing copies do after it, in one line. This App doesn't write those itself: they follow."""
    on = {c.get("calendar") for c in changes} | {b.get("calendar") for b in bound}
    return ["Its block on your work calendar follows in a few minutes, where there is one." if {"gmail", "family"} <= on
            else "Its copy on your other calendar and its block on your work calendar follow in a few minutes, where there "
                 "is one."]


def _kept(ledger, a) -> tuple[list[dict], dict]:
    """A card's changes, and what was kept with it: its events and its plan."""
    try:
        kept = json.loads(ledger.get_meta(f"calendar_change_bound:{a['id']}") or "{}")
        return json.loads(a["params_json"]).get("changes") or [], kept
    except ValueError:
        raise Unshown("event") from None


def _exact(ledger, a, tz) -> list[str]:
    """What an open card's write rests on, from the record (said). Unshown when it can't be read, shown or answered on
    his site."""
    changes, kept = _kept(ledger, a)
    bound = kept.get("bound") or []
    if kept.get("guests"):
        raise Unshown("guests")
    if not kept.get("whole"):
        raise Unshown("part")
    lines = said(changes, bound, tz, ledger.now().astimezone(tz).date())
    _one_day(changes, bound)
    _covered(changes[0], kept, tz)
    return lines


def _fits(strings: list[str]) -> list[str]:
    """Them, when Cain's link takes them all: it drops the whole offer for one too many or too long, and says nothing."""
    if len(strings) > LINES_MAX or any(len(x.encode("utf-16-le")) // 2 > LINE_MAX for x in strings):
        raise Unshown("long")
    return strings


def _named(lines: Callable[[list[dict], list[dict]], list[str]], changes: list[dict], bound: list[dict]) -> str:
    """What a tap was for, as its card says it (`lines`), for the App's own line in Discord (HTML-safe): on one line, a
    long title or place shortened as it is on his pages, and none of it a link."""
    def short(x: dict) -> dict:
        shown = x.get("print") or {}
        return {**x, "title": _line(str(x.get("title")), 80) or "(no title)",
                **({"location": _line(x["location"], 80)} if x.get("location") else {}),
                **({"print": {**shown, "location": _line(_place(x), 80)}} if shown else {})}
    try:
        text = " ".join(lines([short(c) for c in changes], [short(b) for b in bound]))
    except Unshown:                          # two that only their ends tell apart: whole, as the card had them
        text = " ".join(lines(changes, bound))
    return render.family_text(render.defang(render.no_dashes(text)))

def offer(ledger, text: str, buttons, tz) -> dict | str | None:
    """For a card as it goes out: what his site shows for it, or None when it is no card of a change typed there: the
    card's lines as sent, all the write rests on that they don't already say to the letter (_exact), and the answers as
    worded. Kept, for the tap's check.
    A card of such a change that his site can't show whole: the line that says so on the card (unshown_line)."""
    for row in buttons or []:
        for b in row:
            got = approvals.parse_callback_data(str(b[1])) if len(b) > 1 else None
            undo = choices.parse(str(b[1])) if len(b) > 1 else None
            if undo and choices.kind_of(ledger, undo) == UNDO_CHOICE:
                return _undo_offer(ledger, text, str(b[0]), undo, tz)
            if got is None or got[0] != "approve":
                continue
            a = _open(ledger.db, got[1], ledger.now())
            if a is None or not typed_on_site(ledger, a["job_id"]):
                return None
            lines = [line.strip() for line in render.plain(text).splitlines() if line.strip()]
            try:
                exact = _exact(ledger, a, tz)        # a long dash is a hyphen in Discord; what he signs has it as it is
                own = {render.no_dashes(x): x for x in exact}
                lines = [h + own.get(x[len(h):], x[len(h):]) for x in lines for h in [HEAD if x.startswith(HEAD) else ""]]
                strings = _fits(lines + [x for x in exact if x not in lines and HEAD + x not in lines]
                                + ["Answers: " + " / ".join(str(x[0]) for x in row)])
            except Unshown as e:
                return unshown_line(_why(e))
            ledger.set_meta(f"site_change:{got[1]}", json.dumps(strings))
            return {"kind": KIND, "id": f"{got[1]}-{_mark(*_kept(ledger, a))}", "strings": strings,
                    "answers": sorted(ANSWERS)}
    return None


def _yes(ledger, column: str, value: str, db=None):
    """The approval his yes to a change typed on his site was given with, by its proposal ("p.id"), its request
    ("p.job_id") or itself ("a.nonce"): the newest, or None."""
    a = (db or ledger.db).execute(
        "SELECT a.nonce, a.consumed_at, p.id, p.params_json, p.job_id FROM approvals a JOIN proposals p ON "
        f"p.id=a.proposal_id WHERE {column}=? AND p.effect_type=? AND a.outcome='approve' ORDER BY a.consumed_at DESC, "
        "a.rowid DESC LIMIT 1", (value, effects.CALENDAR_CHANGE)).fetchone()
    return a if a is not None and typed_on_site(ledger, a["job_id"]) else None


def undoable(ledger, pid: str, db=None) -> bool:
    """Whether Undo of a finished change typed on his site is safe, and can be shown, as far as the record says: one
    change on one day, each write of it with the version it left (or an event taken off with all it was), and each for
    one event of the card on the very version the card showed, all of them. An ended copy can be left off: never."""
    row = (db or ledger.db).execute(
        "SELECT x.job_id, x.undo_state, x.undo_json, p.id, p.params_json FROM calendar_changes x JOIN proposals p ON "
        "p.id=x.proposal_id WHERE x.proposal_id=?", (pid,)).fetchone()
    if row is None or row["undo_state"] != "open" or not typed_on_site(ledger, row["job_id"]):
        return False
    try:
        changes, kept = _kept(ledger, row)
        bound, steps = kept.get("bound") or [], json.loads(row["undo_json"] or "[]")
        _one_day(changes, bound)
        _covered(changes[0], kept, timezone.utc)
    except (Unshown, ValueError):
        return False
    if not steps or not all((s.get("etag") or s.get("how") == "restore") and not s.get("changed_since")
                            and not any(r.get("ended") for r in s.get("rows") or []) for s in steps):
        return False
    if changes[0]["op"] == "add":
        return len(steps) == len(kept["plan"]) == 1 and steps[0].get("how") in ("drop", "delete") \
            and steps[0].get("cal") == changes[0]["calendar"] and _event_of(steps[0]) == _added(ledger, pid, steps[0]["cal"])
    back = [(s.get("cal"), _event_of(s), s.get("was") or None) for s in steps]
    return sorted(back, key=str) == sorted(((b["calendar"], b.get("id"), b.get("etag")) for b in bound), key=str)


def _event_of(step: dict) -> str:
    return str(step.get("id") or step.get("href") or "").rsplit("/", 1)[-1]


def _added(ledger, pid: str, calendar: str) -> str:
    """The event a signed add makes, by the id it is written under (calendar_change._uid, from the card's own key):
    Undo takes off that one and no other."""
    try:
        keys = json.loads(ledger.get_meta(f"calendar_change_keys:{pid}") or "[]") or [f"{pid}:0"]
    except ValueError:
        return ""
    uid = hashlib.sha256(f"calendar_change:{keys[0]}".encode()).hexdigest()[:32]
    return f"hm-{uid}.ics" if calendar == "family" else f"cm{uid}"


def no_undo(ledger, pid: str, whole: bool, db) -> str:
    """Why a receipt with something written has no Undo on his site, for a change typed there, or ""."""
    row = db.execute("SELECT undo_state, undo_json FROM calendar_changes WHERE proposal_id=?", (pid,)).fetchone()
    if row is None or row["undo_state"] != "open" or (row["undo_json"] or "[]") == "[]" or _yes(ledger, "p.id", pid, db) is None:
        return ""
    return NO_UNDO if whole else NO_UNDO_PART


def _put_back(c: dict, bound: list[dict], tz, today: date) -> list[str]:
    """What Undo comes to, a line for each event: the record of the change, read backwards."""
    if c["op"] == "add":
        start, end = _when(c["start"], tz), _when(c["end"], tz)      # a whole day's own end is its last day itself
        end += timedelta(days=not isinstance(end, datetime))
        return [f'Take "{_plain(c["title"])}" off {_at(start, end, today)}. {_on([c["calendar"]])}']
    same: dict[tuple, tuple[tuple, list[str]]] = {}
    for b in bound:
        on = same.setdefault((b.get("title"), *_moments(b, tz)), (_times(b, tz), []))[1]
        if b["calendar"] in on:              # two he couldn't tell apart: never one line
            raise Unshown("event")
        on.append(b["calendar"])
    return [f'Put "{_plain(title)}" back to {_at(*times, today)}. {_on(on)}' for (title, *_), (times, on) in same.items()]


def _undo_offer(ledger, text: str, label: str, nonce: str, tz) -> dict | None:
    """What his site shows for Undo on a receipt: what Undo comes to, the receipt as sent, the change to the letter and
    when he said yes to it. None when it isn't the Undo of one change typed there: it is answered in Discord then."""
    c = ledger.db.execute("SELECT target FROM choices WHERE nonce=?", (nonce,)).fetchone()
    a = _yes(ledger, "p.id", c["target"]) if c is not None else None
    if a is None or not undoable(ledger, a["id"]):
        return None
    changes, kept = _kept(ledger, a)
    today = ledger.now().astimezone(tz).date()
    at = datetime.fromisoformat(a["consumed_at"]).astimezone(tz)
    lines = [line.strip() for line in render.plain(text).splitlines() if line.strip()]
    try:
        strings = _fits(_put_back(changes[0], kept.get("bound") or [], tz, today)
                        + _follows(changes, kept.get("bound") or []) + lines
                        + [f"The change was: {x}" for x in _exact(ledger, a, tz)] + [
                            f"You said yes to it on {_day(at, today)}, at {_hour(at.replace(second=0))}.",
                            "If any of it was changed since, all of it is left as it is.",
                            f"Answers: {label}"])
    except Unshown:                      # his site then says its buttons are in Discord (end_said)
        return None
    ledger.set_meta(f"site_change:{nonce}", json.dumps(strings))
    return {"kind": UNDO, "id": f"{nonce}-{_mark(changes, kept)}", "strings": strings, "answers": [UNDO]}


def tie(ledger, oid: int, pid: str, db) -> None:
    """Keeps with one of this App's messages, as it is queued, the yes it says the outcome of: that change's own, whatever
    he says yes to before it goes out. "" when he gave none."""
    p = db.execute("SELECT job_id FROM proposals WHERE id=?", (pid,)).fetchone()
    if p is not None and typed_on_site(ledger, p["job_id"]):
        a = _yes(ledger, "p.id", pid, db)
        ledger.set_meta(f"site_change_end:{oid}", a["nonce"] if a is not None else "", db)


def owed(ledger, row, db, tz) -> None:
    """A message went out with no word for his site, the database not saying which change it is of (outbox.END_TRIES): one
    more follows that points to it and names the change, under the same yes. Once, and not when his site has a newer
    word coming."""
    tied = ledger.get_meta(f"site_change_end:{row['id']}")
    if not tied or row["text"].startswith(END_LATE) or db.execute(
            "SELECT 1 FROM outbox o JOIN meta m ON m.key='site_change_end:' || o.id WHERE o.job_id=? AND o.id>? AND m.value=?",
            (row["job_id"], row["id"], tied)).fetchone():
        return
    text = END_LATE
    try:
        changes, kept = _kept(ledger, _yes(ledger, "a.nonce", tied, db))
        text += f"\n{CHANGE_WAS}" + _named(lambda c, b: said(c, b, tz, ledger.now().astimezone(tz).date()), changes,
                                           kept.get("bound") or [])
    except (Unshown, ValueError, KeyError, TypeError, AttributeError):
        pass                                 # it points to the message all the same
    oid = ledger.enqueue(chat_id=row["chat_id"], kind="reply", job_id=row["job_id"], text=text, db=db)
    ledger.set_meta(f"site_change_end:{oid}", tied, db)


def end(ledger, row) -> dict | None:
    """For one of this App's own messages as it goes out: the change typed on his site it says the outcome of ("id", the
    card he said yes on), its place ("n", later is newer), and the change in words when it isn't the first (`again`)."""
    if row["kind"] != "reply" or not row["job_id"]:
        return None
    tied = ledger.get_meta(f"site_change_end:{row['id']}")
    if tied is not None:
        a = _yes(ledger, "a.nonce", tied) if tied else None
    else:                        # about the request, not one change of it: sure only while it has had just the one
        one = ledger.db.execute(
            "SELECT COUNT(*) FROM proposals p WHERE p.job_id=? AND p.effect_type=? AND EXISTS(SELECT 1 FROM approvals a "
            "WHERE a.proposal_id=p.id AND a.outcome='approve')", (row["job_id"], effects.CALENDAR_CHANGE)).fetchone()[0] == 1
        a = _yes(ledger, "p.job_id", row["job_id"]) if one else None
    if a is None or row["created_at"] < a["consumed_at"]:
        return None
    again = ledger.db.execute(
        "SELECT 1 FROM outbox o LEFT JOIN meta m ON m.key='site_change_end:' || o.id WHERE o.job_id=? AND o.kind='reply' "
        "AND o.id<? AND o.created_at>=? AND COALESCE(m.value, ?)=? LIMIT 1",
        (row["job_id"], row["id"], a["consumed_at"], a["nonce"], a["nonce"])).fetchone() is not None
    return {"id": a["nonce"], "n": row["id"], "again": again}


def end_said(ledger, got: dict, text: str, buttons, site, tz) -> dict:
    """`end` as the link takes it: with the message's own words, no button of it left unsaid."""
    lines = [line.strip() for line in render.plain(text).splitlines() if line.strip()]
    if got["again"]:
        try:
            exact = _exact(ledger, _open(ledger.db, got["id"], ledger.now()), tz)
            lines = [x for x in lines if not x.startswith(CHANGE_WAS)] + [CHANGE_WAS + x for x in exact]
        except Unshown:
            pass
    if buttons and not site:
        lines.append(IN_DISCORD)
    said_ = "\n".join(lines)
    return {"id": got["id"], "n": got["n"], "text": said_ if len(said_) <= END_MAX else END_LONG}


def refusal(ledger, press: dict, signed: bool = False) -> str:
    """Why a press on a card can't be taken, or "". `signed`: this file's own press for a tap it claimed, said by
    the caller apart from the press (nothing in a press can say it). A signed tap holds the card (claim): any other answer loses. A press
    from his site on a typed change's card with no signed tap behind it is refused, from the first day."""
    data = str(press.get("custom_id", ""))[2:]
    got, undo = approvals.parse_callback_data(data), choices.parse(data)
    if signed:
        return ""
    if undo and choices.kind_of(ledger, undo) == UNDO_CHOICE:
        if _held(ledger, undo):
            return HELD
        c = ledger.db.execute("SELECT target FROM choices WHERE nonce=?", (undo,)).fetchone()
        ours = any(_yes(ledger, "p.id", pid) is not None for pid in c["target"].split())
        return UNDO_UNSIGNED if ours and press.get("app") == handover.SITE_APP else ""
    if got is None:
        return ""
    if _held(ledger, got[1]):
        return HELD
    if press.get("app") != handover.SITE_APP:
        return ""
    a = _open(ledger.db, got[1], ledger.now())
    return UNSIGNED if a is not None and typed_on_site(ledger, a["job_id"]) else ""


HOLD = timedelta(minutes=2)       # a hold older than this is no hold: the tap that set it is settled by `found`


def _held(ledger, nonce: str) -> bool:
    try:
        at = datetime.fromisoformat((ledger.get_meta(f"site_change_held:{nonce}") or "").split(" ", 1)[0])
    except ValueError:
        return False
    return timedelta(0) <= ledger.now() - at < HOLD


class Change:
    """The kind "change" (site_taps.Kind). `press`: the controller's taking of a tap on a card: (outcome, words).
    `tz`: his home time, asked for at each tap."""

    answers, line, gone, not_done, open_still = ANSWERS, LINE, GONE, NOT_DONE, "The card is still open."
    by_words = True                          # "undo that" in Discord takes it back (site_taps.Taps._take)

    def __init__(self, ledger, press: Callable[[dict], tuple[str, str]], tz: Callable):
        self.ledger, self.press, self.tz = ledger, press, tz
        self._acting: set[str] = set()       # taps whose act is running: `found` waits for it

    # What the kind "undo" does its own way.
    def _says(self, changes: list[dict], bound: list[dict]) -> list[str]:
        return said(changes, bound, self.tz(), self.ledger.now().astimezone(self.tz()).date())

    def _row(self, id: str, db=None):
        return _open(db or self.ledger.db, id, self.ledger.now())

    def _is_live(self, a) -> bool:
        return _live(a, self.ledger.now())

    def _button(self, tap: Tap) -> str:
        return f"k:{'a' if tap.answer == 'do' else 'd'}:{_parts(tap.id)[0]}"

    def _taken(self, a, tap: Tap) -> Word | None:
        """The word for a card this very tap used up, from the records; None when it didn't."""
        if a is not None and a["consumed_at"] is not None and a["consumed_update_id"] == self._press_id(tap) \
                and a["outcome"] in ANSWERS.values():
            return Word("sending" if a["outcome"] == "approve" else "declined")
        return None

    def _strings(self, nonce: str) -> tuple[str, ...] | None:
        try:
            got = json.loads(self.ledger.get_meta(f"site_change:{nonce}") or "null")
        except ValueError:
            return None
        return tuple(got) if isinstance(got, list) and got and all(isinstance(x, str) for x in got) else None

    def _card(self, id: str):
        """The card an id is of, with its strings: only when its mark is that of what is kept of it now."""
        nonce, mark = _parts(id)
        a, strings = self._row(nonce), self._strings(nonce)
        try:
            return (a, strings) if a is not None and strings and mark == _mark(*_kept(self.ledger, a)) else (None, None)
        except Unshown:
            return None, None

    def find(self, id: str) -> Offer | None:
        a, strings = self._card(id)
        return Offer(strings, frozenset(self.answers)) if self._is_live(a) else None

    def came(self, tap: Tap) -> Word | None:
        """What came of the card this tap is for, once it is answered, there or in Discord, however long ago. None while
        it is open, or when the tap isn't on what the card says. Reads the ledger only."""
        a, strings = self._card(tap.id)
        return self._outcome(a) if a is not None and digest(strings) == tap.shown else None

    def idle(self, tap: Tap) -> Word | None:
        """For a tap told "sending" because another one held the card: what it hears once that one left it unused. None
        while it is held, and when it was answered (came)."""
        nonce = _parts(tap.id)[0]
        held = _held(self.ledger, nonce)     # read before the card: a tap answers the card first, then lets go of it
        a = self._row(nonce)
        if held or a is None or a["consumed_at"] is not None:
            return None
        return Word("refused", f"{NOT_FIRST} {self.open_still}") if self._is_live(a) else Word("nothing", self.gone)

    def _outcome(self, a) -> Word | None:
        if a["consumed_at"] is None or a["outcome"] not in ANSWERS.values():
            return None
        if a["outcome"] == "decline":
            return Word("declined")
        row = self.ledger.db.execute("SELECT state, undo_state FROM calendar_changes WHERE proposal_id=?", (a["id"],)).fetchone()
        if row is None:                      # the run hasn't begun, or it ended without a write of its own to follow
            return Word("sending") if a["state"] in ("approved", "auto_approved", "executing") else Word(
                "error", FAILED if a["state"] in ("expired", "cancelled", "refused", "failed") else ENDED)
        if row["state"] in ("done", "landed_late"):
            return Word("undone" if row["undo_state"] == "undone" else "done")
        return Word("sending") if row["state"] in CHECKING else Word("error", FAILED)

    def claim(self, tap: Tap, db) -> Word | str:
        """The card is held for this tap in the write that keeps the tap's id: any other answer loses (refusal)."""
        now, nonce = self.ledger.now(), _parts(tap.id)[0]
        a = self._row(nonce, db)
        if not self._is_live(a):
            return Word("nothing", self.gone)
        # The check and the set are one statement: taken only when no hold stands (none, or one run out).
        took = db.execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value "
            "WHERE substr(meta.value, 1, instr(meta.value, ' ') - 1) < ?",
            (f"site_change_held:{nonce}", f"{now.isoformat()} {tap.device}:{tap.nonce}",
             (now - HOLD).isoformat())).rowcount == 1
        if not took:                         # another tap holds it, and what comes of that one isn't known yet
            return Word("sending")
        if tap.answer == "not":
            return ""
        if tap.answer == "do":
            site_guard.mark(self.ledger, a["id"], tap, self._press_id(tap), db)
        changes, kept = _kept(self.ledger, a)
        return self.line + _named(self._says, changes, kept.get("bound") or [])

    @staticmethod
    def _press_id(tap: Tap) -> int:
        return handover.SITE_ID_MIN + int(tap.nonce[:13], 16)

    def _give_back(self, tap: Tap) -> None:
        """The card is open to any answer again, if this tap is the one holding it."""
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=? AND value LIKE ?",
                       (f"site_change_held:{_parts(tap.id)[0]}", f"% {tap.device}:{tap.nonce}"))

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        """His answer, taken as a tap in Discord is. The card is always given back: used up, or open again."""
        self._acting.add(tap.nonce)
        try:
            a = self._row(_parts(tap.id)[0])
            why = stands()
            if why:
                return Word("refused", f"That tap wasn't taken: {why}. {self.open_still}")
            if a is None or a["message_id"] is None:
                return Word("nothing", self.gone)
            paused = site_guard.over(self.ledger, tap.device, tap.label) if tap.answer == "do" else ""      # never an Undo
            if paused:
                return Word("refused", paused)
            got, said = self.press({"id": str(self._press_id(tap)), "token": "", "app": handover.SITE_APP,
                                    "custom_id": self._button(tap), "message_id": str(a["message_id"]),
                                    "by": tap.device})
        finally:
            self._acting.discard(tap.nonce)
            self._give_back(tap)
        if got == "ok":
            a = self._row(_parts(tap.id)[0])
            return self._taken(a, tap) or (Word("declined") if tap.answer == "not" else
                                           a is not None and self._outcome(a) or Word("sending"))
        why = (render.plain(said) or "the card turned it down").rstrip(".")
        return Word("refused", f"That tap wasn't taken: {why}."
                    + (f" {self.open_still}" if self._is_live(self._row(_parts(tap.id)[0])) else ""))

    def found(self, tap: Tap) -> Word | None:
        """A tap claimed before a stop: sure at once, from the records. His answer and the request's approval are one
        write: used up by this tap, it went. Still open: nothing was or will be done, and it is given back."""
        if tap.nonce in self._acting:
            raise RuntimeError("its act is still running")     # asked again: nothing is settled or given back yet
        a = self._row(_parts(tap.id)[0])
        self._give_back(tap)
        return self._taken(a, tap) or Word("error", self.not_done if self._is_live(a) else self.gone)


class Undo(Change):
    """The kind "undo": the Undo button on the receipt of one finished change, pressed as in Discord. What came of it
    is the change's next `end`."""

    answers, line, gone, not_done, open_still = {UNDO: UNDO}, UNDO_LINE, UNDO_GONE, UNDO_NOT_DONE, "Undo is still open."
    by_words = False                         # nothing is left to undo then

    def _says(self, changes: list[dict], bound: list[dict]) -> list[str]:
        return _put_back(changes[0], bound, self.tz(), self.ledger.now().astimezone(self.tz()).date())

    def _row(self, id: str, db=None):
        return (db or self.ledger.db).execute(
            "SELECT c.nonce, c.message_id, c.expires_at, c.consumed_at, c.consumed_update_id, x.undo_state, p.id, "
            "p.params_json FROM choices c JOIN calendar_changes x ON x.proposal_id=c.target JOIN proposals p ON p.id=c.target "
            "WHERE c.nonce=? AND c.kind=?",
            (id, UNDO_CHOICE)).fetchone()

    def _is_live(self, a) -> bool:
        return a is not None and a["consumed_at"] is None and a["message_id"] is not None \
            and datetime.fromisoformat(a["expires_at"]) > self.ledger.now() and undoable(self.ledger, a["id"])

    def _outcome(self, a) -> Word | None:
        """What came of the undo, whichever of his ways asked for it. None while this one is open or ran out unused."""
        if a["undo_state"] in ("requested", "undoing", "settling", "undone"):
            return Word("undone" if a["undo_state"] == "undone" else "sending")
        if a["consumed_at"] is None:
            return None
        return Word("error", UNDO_FAILED if self._began(a) else self._not_begun(a))

    def _began(self, a) -> str | None:
        """What this very button asked the undo of: kept in the write that used it up (calendar_change.undo_chosen)."""
        return self.ledger.get_meta(f"{UNDO_BY}{a['nonce']}")

    def _not_begun(self, a) -> str:
        """Nothing was asked for. Used up with no mark at all, before there were any: nobody can say."""
        return UNDO_UNSURE if self._began(a) is None else UNDO_NOT_BEGUN

    def _button(self, tap: Tap) -> str:
        return f"k:{choices.callback_data(_parts(tap.id)[0])}"

    def _taken(self, a, tap: Tap) -> Word | None:
        """The button is used up and the undo asked for in one write. Used with nothing asked for (stopped, or nothing
        left to undo): he hears that instead of waiting for an outcome."""
        if a is None or a["consumed_at"] is None or a["consumed_update_id"] != self._press_id(tap):
            return None
        return Word("sending") if a["undo_state"] != "open" or self._began(a) else Word("error", self._not_begun(a))

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        if commands.is_paused(self.ledger):          # before the button is used up: it is there afterward
            self._give_back(tap)
            return Word("refused", UNDO_STOPPED)
        return super().act(tap, stands)

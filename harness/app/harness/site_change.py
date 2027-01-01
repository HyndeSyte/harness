"""A calendar change he typed on his site: his signed tap on the exact change is what does it (site_taps.py).

Typed words prove nothing: the change Cain hands over for them always waits on a card (runner, the "site" flag). The
card goes to the link with its id and the strings his page shows; his device signs the id, his answer and a digest of
the strings. This kind finds the open card by that id and takes the tap as a tap in Discord is taken, once. The card
in Discord stays and closes when either is used. A fresh card (the event changed) has a new id.
"""
from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone

from . import approvals, effects, handover, render
from .site_taps import Offer, Tap, Word

KIND = "change"
ANSWERS = {"do": "approve", "not": "decline"}
LINE = "you tapped Do it on your site for the change on the card above."
GONE = "That tap wasn't taken: that card isn't open any more. A newer card under your message is the one to tap."
NOT_DONE = "That tap didn't go through and nothing changed. The card is still open."
HELD = "Not taken: that card is being answered from his site right now. Nothing more was done."
UNSIGNED = ("Not taken: on his site this card is answered only with Do it or Not now under his message, which his "
            "device signs. The card in Discord works as ever. Nothing changed.")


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
}


def unshown_line(key=None) -> str:
    """The card's line for it: the App's own fixed words, picked by one of WHY's keys (anything else: the plainest)."""
    return (f"On your site this card can't be answered: it has {WHY.get(key if isinstance(key, str) else None, WHY['detail'])}. "
            "Its buttons here in Discord work as ever.")


def _why(e: Unshown) -> str:
    """Which of WHY's keys it carries; whatever else it holds is never read out."""
    key = e.args[0] if e.args else None
    return key if isinstance(key, str) and key in WHY else "detail"


# Every field of a change the writer may read (effects._CHANGE_KEYS and "kind", "every"). One not here: Unshown.
FIELDS = ("op", "title", "calendar", "dates", "start", "end", "days", "until", "every", "kind", "location")
# The fields each kind of change is said in plain words with (_one), beside its title, calendar and place. Any other
# field it carries is shown as it is written, never dropped; so is a kind of change not here, whole.
SAID = {"move": {"dates", "start", "end"}, "remove": {"dates"}, "end_series": {"dates", "days"},
        "add": {"start", "end"}, "add_series": {"start", "end", "days", "every"}}
_DAYS = {"MO": "Monday", "TU": "Tuesday", "WE": "Wednesday", "TH": "Thursday", "FR": "Friday", "SA": "Saturday",
         "SU": "Sunday"}
# What a card's lines always hold (one that can't: Unshown, and the card is answered in Discord):
# - a length is time that passes, never one hour of the clock less another: on a clock-change night the two differ;
# - an hour that comes twice that night says which one it is, and two such hours are never taken for the same;
# - every move, removal and end of a repeat has an event found for it, and a removal one for each of its days;
# - a move is of one day, and its line, or the one event's line under it, leaves no doubt which event goes where;
# - two events on one calendar are never said as one, nor one day of a repeat together with an event of its own;
# - a title or a place is one line inside its quotes: it can't read as more of the card.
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


def _plain(text) -> str:
    """A title or a place on one line, its own double quotes made single."""
    return re.sub('["\u201c\u201d]', "'", " ".join(str(text).split()))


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
    """When a bound event starts and ends as his card found it; a whole day's end is the day after its last (`print`).
    Unshown when either isn't known: he is never asked about an event he can't see the length of."""
    shown = b.get("print") or {}
    if not (b.get("start") and shown.get("end")):
        raise Unshown("event")
    start, end = _when(b["start"], tz), _when(shown["end"], tz)
    _span(start, end, 0)
    return start, end


def _moments(b: dict, tz) -> tuple:
    """_times to compare by: in one zone, two times an hour apart can read the same (_twice)."""
    return tuple(t.astimezone(timezone.utc) if isinstance(t, datetime) else t for t in _times(b, tz))


def _at(start, end, today: date) -> str:
    """Tuesday, Jan 5, 2:00 to 3:00 PM; both days of one over midnight; Tuesday, Jan 5 to Saturday, Jan 9, all day.
    A whole day's `end` is the day after its last."""
    if not isinstance(start, datetime):
        last = end - timedelta(days=1)
        return _day(start, today) + (f" to {_day(last, today)}" if last > start else "") + ", all day"
    if start.date() == end.date():
        return f"{_day(start, today)}, {_hours(start, end)}"
    return f"{_day(start, today)}, {_hour(start)} to {_day(end, today)}, {_hour(end)}"


def _place(b: dict) -> str:
    return _plain((b.get("print") or {}).get("location") or "")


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
    """The bound events a move or a removal can say itself: each named as the change names it, all at the same hours and
    one place, all days of a repeat or none, on just the change's days, on its calendar (a copy on the other one too). [] when that isn't so, or when
    several each run past their day: each is then a line of its own (_event)."""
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
    if op in ("move", "end_series") and len(days) != 1:      # one time for it can't be said of several days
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
        there = _day(start, today)
        if was is None:
            text = f"Move {name} on {on} to {there}, {_hour(start)}."
        elif [_day_of(start)] == days:
            text = f"Move {name} on {on}, from " + (
                _hours(was, start) if isinstance(was, datetime) and not whole else f"{_hour(was)} to {_hour(start)}") + "."
        else:
            text = f"Move {name} from {on}, {_hour(was)} to {there}, {_hour(start)}."
        before = _long(*_span(was, ended, 0)) if mine else ""
        more.append(long.capitalize() + (", as before." if before == long else f", was {before}." if before else "."))
    elif op == "remove":
        text = f"Take {name} off " + (on if not mine else _at(was, ended, today) if len(days) == 1 else
                                      f"{on}, {_hours(was, ended) if isinstance(was, datetime) else 'all day'}") + "."
    elif op == "end_series":
        text = f"End {name} from {on} on" + (f", only on {_and([_DAYS.get(d, d) for d in c['days'].split(',')])}."
                                             if c.get("days") else ".")
    elif op == "add":
        text = f"Add {name} on {_day(start, today)}, {hours}." if same_day else (
            f"Add {name} from {_day(start, today)}" + ("" if whole else f", {_hour(start)}")
            + f" to {_day(end, today)}, {_hour(end)}.")
    else:
        if not whole and (start.utcoffset() != end.utcoffset() or _twice(start)):
            raise Unshown("time")                 # it starts on a clock-change night: later ones have other hours
        every = c.get("every") or "1"
        text = (f"Add {name} every {'week' if every == '1' else every + ' weeks'} on "
                f"{_and([_DAYS.get(d, d) for d in c['days'].split(',')])}, {hours}, from {_day(start, today)} on, "
                "with no end date.")
        nights = (_day_of(end) - _day_of(start)).days
        more += [] if same_day else [f"{long.capitalize()} each time." if whole else
                                     f"It ends {'the next day' if nights == 1 else f'{nights} days later'}."]
    more += [_REST.format("that day" if len(days) == 1 else "those days")] if _of_repeat(mine) else []
    more += [f"At {_plain(c['location'])}."] if c.get("location") else []
    more += [f"It is at {x}." for x in sorted({_place(b) for b in mine} - {""})]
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
            + (f" {_REST.format('that day')}" if _of_repeat([b]) else "") + (f" It is at {_place(b)}." if _place(b) else ""))


# What an event is bound as (calendar_change._bound_of), for a change that goes by another name.
_BOUND_AS = {"remove_runs": "remove", "end_series": "end"}


def _found(c: dict, bound: list[dict], tz) -> bool:
    """Whether the `bound` events are enough to say a change: one at least, and for a removal one on each of its days."""
    spans = [(_day_of(a), _day_of(z) - timedelta(days=not isinstance(z, datetime))) for a, z in
             (_times(b, tz) for b in bound)]
    return bool(spans) and (c["op"] != "remove" or all(
        any(a <= date.fromisoformat(d) <= z for a, z in spans) for d in c["dates"].split(",") if d))


def said(changes: list[dict], bound: list[dict], tz, today: date) -> list[str]:
    """All a card's write rests on, in plain words: each change with every field of it, and each event it is bound to,
    in the change's own line or in one of its own. Unshown when it can't all be shown, when no event was found for a
    change of one, or when it isn't sure which event a change is for. The end of a repeat is always that: its series
    is kept with no hours, so two of one name can't be told apart."""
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
    # An event and its copy on the other calendar are one line; two on one calendar never are.
    rest: list[tuple[tuple, list[dict]]] = []
    for b in left:
        key = (b.get("change"), b.get("op"), b.get("scope"), b.get("title"), *_moments(b, tz), _place(b))
        same = next((bs for k, bs in rest if k == key and all(x.get("calendar") != b.get("calendar") for x in bs)), None)
        if same is None:
            rest.append((key, [b]))
        else:
            same.append(b)
    lines = [_event(bs[0], [str(b.get("calendar")) for b in bs], tz, today) for _, bs in rest]
    if len(set(lines)) != len(lines):            # two he couldn't tell apart
        raise Unshown("event")
    return out + lines


def card_lines(params: dict, seen, summary: list[str], tz, now: datetime) -> list[str]:
    """The lines (HTML-safe) of a card for a change typed on his site, the same in Discord and there. They stand in
    place of the App's own `summary` when that says no more than they do: a line for each change, no date with a
    warning of its own, nothing already there. Otherwise they come after it. `summary` alone when a change can't be
    shown whole: the card then says so (unshown_line) and is answered in Discord."""
    try:
        lines = said(params["changes"], seen.bound if seen is not None else [], tz, now.astimezone(tz).date())
    except Unshown:
        return summary
    # A calendar's own words are made safe for the chat; one that had to change is shown to his site as it is too (offer).
    lines = [render.family_text(render.defang(x)) for x in lines]
    more = len(summary) != len(params["changes"]) or any(c.get("op") not in SAID for c in params["changes"]) or (
        seen is not None and (seen.dated or seen.loose or any(x.startswith("Already") for x in seen.lines)))
    return summary + lines if more else lines


def _exact(ledger, a, tz) -> list[str]:
    """What an open card's write rests on, from the record (said). Unshown when it can't be read or shown."""
    try:
        bound = (json.loads(ledger.get_meta(f"calendar_change_bound:{a['id']}") or "{}").get("bound")) or []
    except ValueError:
        raise Unshown("event") from None
    return said(json.loads(a["params_json"]).get("changes") or [], bound, tz, ledger.now().astimezone(tz).date())


def offer(ledger, text: str, buttons, tz) -> dict | str | None:
    """For a card as it goes out: what his site shows for it, or None when it is no card of a change typed there: the
    card's lines as sent, all the write rests on that they don't already say to the letter (_exact), and the answers as
    worded. Kept, for the tap's check.
    A card of such a change that his site can't show whole: the line that says so on the card (unshown_line)."""
    for row in buttons or []:
        for b in row:
            got = approvals.parse_callback_data(str(b[1])) if len(b) > 1 else None
            if got is None or got[0] != "approve":
                continue
            a = _open(ledger.db, got[1], ledger.now())
            if a is None or not typed_on_site(ledger, a["job_id"]):
                return None
            try:
                exact = _exact(ledger, a, tz)
            except Unshown as e:
                return unshown_line(_why(e))
            lines = [line.strip() for line in render.plain(text).splitlines() if line.strip()]
            strings = lines + [x for x in exact if x not in lines and HEAD + x not in lines] \
                + ["Answers: " + " / ".join(str(x[0]) for x in row)]
            ledger.set_meta(f"site_change:{got[1]}", json.dumps(strings))
            return {"kind": KIND, "id": got[1], "strings": strings, "answers": sorted(ANSWERS)}
    return None


def refusal(ledger, press: dict, signed: bool = False) -> str:
    """Why a press on a card can't be taken, or "". `signed`: this file's own press for a tap it claimed, said by
    the caller apart from the press (nothing in a press can say it). A signed tap holds the card (claim): any other answer loses. A press
    from his site on a typed change's card with no signed tap behind it is refused, from the first day."""
    got = approvals.parse_callback_data(str(press.get("custom_id", ""))[2:])
    if got is None or signed:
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
    """The kind "change" (site_taps.Kind). `press`: the controller's taking of a tap on a card: (outcome, words)."""

    def __init__(self, ledger, press: Callable[[dict], tuple[str, str]]):
        self.ledger, self.press = ledger, press
        self._acting: set[str] = set()       # taps whose act is running: `found` waits for it

    def _strings(self, nonce: str) -> tuple[str, ...] | None:
        try:
            got = json.loads(self.ledger.get_meta(f"site_change:{nonce}") or "null")
        except ValueError:
            return None
        return tuple(got) if isinstance(got, list) and got and all(isinstance(x, str) for x in got) else None

    def find(self, id: str) -> Offer | None:
        strings = self._strings(id)
        if strings is None or not _live(_open(self.ledger.db, id, self.ledger.now()), self.ledger.now()):
            return None
        return Offer(strings, frozenset(ANSWERS))

    def claim(self, tap: Tap, db) -> Word | str:
        """The card is held for this tap in the write that keeps the tap's id: any other answer loses (refusal)."""
        now = self.ledger.now()
        if not _live(_open(db, tap.id, now), now):
            return Word("nothing", GONE)
        # The check and the set are one statement: taken only when no hold stands (none, or one run out).
        took = db.execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value "
            "WHERE substr(meta.value, 1, instr(meta.value, ' ') - 1) < ?",
            (f"site_change_held:{tap.id}", f"{now.isoformat()} {tap.device}:{tap.nonce}",
             (now - HOLD).isoformat())).rowcount == 1
        if not took:
            return Word("nothing", GONE)
        return LINE if tap.answer == "do" else ""

    @staticmethod
    def _press_id(tap: Tap) -> int:
        return handover.SITE_ID_MIN + int(tap.nonce[:13], 16)

    def _give_back(self, tap: Tap) -> None:
        """The card is open to any answer again, if this tap is the one holding it."""
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=? AND value LIKE ?",
                       (f"site_change_held:{tap.id}", f"% {tap.device}:{tap.nonce}"))

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        """His answer, taken as a tap in Discord is. The card is always given back: used up, or open again."""
        self._acting.add(tap.nonce)
        try:
            a = _open(self.ledger.db, tap.id, self.ledger.now())
            why = stands()
            if why:
                return Word("refused", f"That tap wasn't taken: {why}. The card is still open.")
            if a is None or a["message_id"] is None:
                return Word("nothing", GONE)
            action = "a" if tap.answer == "do" else "d"
            got, said = self.press({"id": str(self._press_id(tap)), "token": "", "app": handover.SITE_APP,
                                    "custom_id": f"k:{action}:{tap.id}", "message_id": str(a["message_id"])})
        finally:
            self._acting.discard(tap.nonce)
            self._give_back(tap)
        if got == "ok":
            return Word("sending" if tap.answer == "do" else "declined")
        return Word("refused", f"That tap wasn't taken: {render.plain(said) or 'the card turned it down'}")

    def found(self, tap: Tap) -> Word | None:
        """A tap claimed before a stop: sure at once, from the records. His answer and the request's approval are one
        write: used up by this tap, it went. Still open: nothing was or will be done, and it is given back."""
        if tap.nonce in self._acting:
            raise RuntimeError("its act is still running")     # asked again: nothing is settled or given back yet
        a = _open(self.ledger.db, tap.id, self.ledger.now())
        self._give_back(tap)
        if a is not None and a["consumed_at"] is not None and a["consumed_update_id"] == self._press_id(tap) \
                and a["outcome"] in ANSWERS.values():
            return Word("sending" if a["outcome"] == "approve" else "declined")
        return Word("error", NOT_DONE if _live(a, self.ledger.now()) else GONE)

"""Effects: the only things the harness can ever do to the world.

Default-deny. An effect type that is not defined here does not exist,
whatever a model writes. The model supplies only `effect_type` and the
small set of parameters a definition declares; everything that decides
safety -- reversibility, preconditions, expiry, the resource it may
touch, whether a second model must review it, how to undo it, and what
happens if the remote call succeeded but the Pi died before recording
it -- is fixed here, in code, and versioned with the policy.

v1.4 staging: S0 has no live effects. A private hold on the calendar the
harness itself created unlocks at S2. The one exception is family_event_add,
registered at S1 behind a switch of its own (family_add.py): it stays off
until his tap, and it does not move the stage.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Callable

FAMILY_ADD = "family_event_add"
CALENDAR_CHANGE = "calendar_change"
MAX_CHANGES = 12
MAX_DATES = 60
MAX_DAYS_AHEAD = 2 * 366
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


class ParamError(ValueError):
    pass


class PlainRefusal(ParamError):
    """A refusal he should hear in plain words, not as a malformed reply."""


class ChangeRefusal(PlainRefusal):
    """The same, about a calendar change."""


class LastDay(ChangeRefusal):
    """Cain gave an all-day event's last day the wrong way (from_cain). Its words are for Cain to act on."""


@dataclass(frozen=True)
class Param:
    kind: str                                # "datetime" | "int" | "str"
    required: bool = True
    minimum: int | None = None
    maximum: int | None = None
    max_len: int | None = None
    pattern: str | None = None

    def check(self, name: str, value: Any) -> Any:
        if self.kind == "int":
            if isinstance(value, bool) or not isinstance(value, int):
                raise ParamError(f"{name}: integer required")
            if self.minimum is not None and value < self.minimum:
                raise ParamError(f"{name}: below {self.minimum}")
            if self.maximum is not None and value > self.maximum:
                raise ParamError(f"{name}: above {self.maximum}")
            return value
        if self.kind == "str":
            if not isinstance(value, str):
                raise ParamError(f"{name}: string required")
            if self.max_len is not None and len(value) > self.max_len:
                raise ParamError(f"{name}: longer than {self.max_len}")
            if self.pattern and not re.fullmatch(self.pattern, value):
                raise ParamError(f"{name}: wrong format")
            return value
        if self.kind == "datetime":
            if not isinstance(value, str):
                raise ParamError(f"{name}: ISO datetime string required")
            try:
                dt = datetime.fromisoformat(value)
            except ValueError as exc:
                raise ParamError(f"{name}: not an ISO datetime") from exc
            if dt.tzinfo is None:
                # A time without a zone is two different times on a
                # travel week. Refused rather than guessed.
                raise ParamError(f"{name}: timezone required")
            return value
        if self.kind == "list":
            if not isinstance(value, list):
                raise ParamError(f"{name}: list required")
            if self.maximum is not None and len(value) > self.maximum:
                raise ChangeRefusal(too_many_words(len(value), self.maximum))
            return value
        raise ParamError(f"{name}: unknown param kind {self.kind}")


@dataclass(frozen=True)
class EffectDef:
    name: str
    min_stage: str
    reversible: bool
    ttl_s: int
    reviewer_required: bool
    params: dict[str, Param]
    # Fixed by the controller, never by the model:
    fixed: dict[str, Any] = field(default_factory=dict)
    undo: str = ""
    idempotency: str = ""
    preconditions: tuple[Callable[[dict], str | None], ...] = ()
    # "model": a model may propose it (schema/runner path). "controller":
    # only plain controller code may build it; a model naming it is refused.
    origin: str = "model"
    # Cross-field check on validated params (None when fine).
    shape: Callable[[dict], str | None] | None = None

    def validate(self, params: Any) -> dict:
        if not isinstance(params, dict):
            raise ParamError("params must be an object")
        unknown = set(params) - set(self.params)
        if unknown:
            # A model that tries to set the calendar, the title, the
            # attendees or anything else not declared here is refused
            # whole, not trimmed.
            raise ParamError(f"undeclared params: {sorted(unknown)}")
        out = {}
        for name, spec in self.params.items():
            if name not in params:
                if spec.required:
                    raise ParamError(f"{name}: required")
                continue
            out[name] = spec.check(name, params[name])
        if self.shape is not None:
            why = self.shape(out)
            if why:
                raise ParamError(why)
        return out


def _mirror_shape(p: dict) -> str | None:
    if p["op"] == "delete":
        extra = set(p) - {"op", "event_id"}
        return f"delete takes only event_id, not {sorted(extra)}" if extra else None
    missing = {"start", "end", "title"} - set(p)
    if missing:
        return f"{p['op']} needs {sorted(missing)}"
    from datetime import datetime as _dt
    if _dt.fromisoformat(p["end"]) <= _dt.fromisoformat(p["start"]):
        return "end must be after start"
    return None


# Letters by category but drawn as nothing, and the object placeholder.
_BLANK_LOOKING = frozenset({0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x2800, 0x3164, 0xFFA0,
                            0x1D159, 0xFFFC})
_ZWJ, _ZWNJ, _VS16 = "\u200d", "\u200c", "\ufe0f"
_YEARS = (2000, 2100)    # far enough for any real event, and safe to convert between zones


def _joiner_fits(value: str, i: int) -> bool:
    """The two joiners real text uses: U+200D between emoji, U+200C between
    letters of Arabic script (Persian needs it). Anywhere else they are hidden."""
    before = value[:i].rstrip(_VS16)[-1:]
    after = value[i + 1:i + 2]
    if not before or not after:
        return False
    if value[i] == _ZWJ:
        return unicodedata.category(before) in ("So", "Sk") and unicodedata.category(after) == "So"
    return 0x0600 <= ord(before) <= 0x06FF and 0x0600 <= ord(after) <= 0x06FF


def _plain_text(value: str) -> bool:
    """No control, format, line-separator, private-use or unassigned characters,
    nothing unpaired and nothing invisible: nothing that could start a new calendar
    property, fake a line on a card, or make a card read differently from what is
    written."""
    for i, c in enumerate(value):
        if c in (_ZWJ, _ZWNJ):
            if not _joiner_fits(value, i):
                return False
        elif unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp", "Cn", "Co") \
                or ord(c) in _BLANK_LOOKING:
            return False
    return True


def _visible(value: str) -> bool:
    """At least one letter, digit or symbol. _plain_text has refused the blank-looking ones."""
    return any(unicodedata.category(c)[0] in "LNS" for c in value)


def _family_shape(p: dict) -> str | None:
    title, location = p["title"], p.get("location", "")
    if not _plain_text(title) or not _plain_text(location):
        raise PlainRefusal("the title or location has an invisible or special character "
                           "I can't show you exactly on a card")
    if not _visible(title):
        raise PlainRefusal("the title is blank")
    if location.strip() and not _visible(location):
        raise PlainRefusal("the location is blank")
    start, end = datetime.fromisoformat(p["start"]), datetime.fromisoformat(p["end"])
    for dt in (start, end):
        if not _YEARS[0] <= dt.year <= _YEARS[1]:
            raise PlainRefusal(f"the year has to be between {_YEARS[0]} and {_YEARS[1]}")
        if dt.second or dt.microsecond:
            raise PlainRefusal("the times have to be whole minutes")  # the card shows no seconds
    if end <= start:
        raise PlainRefusal("the end has to be after the start")
    return None


_CHANGE_KEYS = frozenset({"calendar", "op", "title", "dates", "start", "end", "days", "until", "location"})
_DAY_NAMES = re.compile(r"(?:MO|TU|WE|TH|FR|SA|SU)(?:,(?:MO|TU|WE|TH|FR|SA|SU)){0,6}")
# Harness 0.25.0: which of its own school-run blocks a rule-based removal keeps (remove_runs's days): "dropoff" or
# "pickup", each alone (every one of that kind) or with a day of the week ("pickup:FR", Friday pickups).
_KEEP_ONE = r"(?:dropoff|pickup)(?::(?:MO|TU|WE|TH|FR|SA|SU))?"
KEEP_RUNS = re.compile(_KEEP_ONE + r"(?:," + _KEEP_ONE + r"){0,15}")
# Harness 0.26.0: his standing school-runs rule (school_rule.py), set by a rule change with kind "runs": which runs the
# sync puts on his Gmail calendar ahead, in KEEP_RUNS's grammar, or "both" or "none".
RUNS_RULE = re.compile(r"both|none|" + KEEP_RUNS.pattern)


def _change_date(text: str) -> bool:
    if not DATE_RE.fullmatch(text):
        return False
    try:
        return _YEARS[0] <= datetime.fromisoformat(text).year <= _YEARS[1]
    except ValueError:
        return False


def _change_time(text: str, *, day_ok: bool = False) -> bool:
    if day_ok and _change_date(text):
        return True
    try:
        when = datetime.fromisoformat(text)
    except ValueError:
        return False
    return when.tzinfo is not None and not when.second and not when.microsecond \
        and _YEARS[0] <= when.year <= _YEARS[1]


def _one_change(c: Any) -> None:
    # "kind" came with rules and "every" with repeats; a change written before them has neither.
    if not isinstance(c, dict) or not _CHANGE_KEYS <= set(c) <= _CHANGE_KEYS | {"kind", "every"} \
            or not all(isinstance(v, str) for v in c.values()):
        raise ParamError("a change has the wrong shape")
    if c["calendar"] not in ("family", "gmail"):
        raise ParamError("a change names an unknown calendar")
    op = c["op"]
    if op not in ("remove", "remove_runs", "end_series", "move", "add", "add_series", "rule"):
        raise ParamError("a change has an unknown op")
    for text in (c["title"], c["location"]):
        if len(text) > 200 or not _plain_text(text):
            raise ChangeRefusal("the title or location has an invisible or special character, or "
                                "is too long")
    if not _visible(c["title"]):
        raise ChangeRefusal("which event isn't clear")
    if op == "rule" and c.get("kind") == "runs":
        # 0.26.0: which school runs go on his Gmail calendar ahead (school_rule.py). No dates, no calendar write.
        if c["calendar"] != "gmail" or not RUNS_RULE.fullmatch(c["days"]):
            raise ChangeRefusal("which school runs should go on ahead isn't clear")
        if any(c[k] for k in _CHANGE_KEYS - {"calendar", "op", "title", "days"}):
            raise ParamError("rule doesn't fit dates or times")
        return
    if op == "rule":
        # What a Family event's name means for him (family_rules.py). No dates, no calendar write.
        if c["calendar"] != "family" or c.get("kind") not in ("me", "kids", "school", "none"):
            raise ChangeRefusal("what that event means for you isn't clear")
        if any(c[k] for k in _CHANGE_KEYS - {"calendar", "op", "title"}):
            raise ParamError("rule doesn't fit dates or times")
        return
    if c.get("kind"):
        raise ParamError(f"{op} doesn't fit kind")
    if c.get("every", "") not in ("", "1", "2", "3", "4") or (c.get("every") and op != "add_series"):
        raise ChangeRefusal("I couldn't read how often that repeats")
    days =[x for x in c["dates"].split(",") if x]
    if len(days) > MAX_DATES or not all(_change_date(x) for x in days):
        raise ChangeRefusal("I couldn't read those dates")
    if op in ("remove", "remove_runs", "end_series", "move") and not days:
        raise ChangeRefusal("which days isn't clear")
    if op == "remove_runs":
        _runs_change(c, days)
        return
    need = {"remove": ("dates",), "end_series": ("dates",), "move": ("dates", "start", "end"),
            "add": ("start", "end"), "add_series": ("start", "end", "days")}[op]
    for key in _CHANGE_KEYS - {"calendar", "op", "title", "location"}:
        if key == "days" and op == "end_series":      # only those days of the week, if named
            continue
        if key == "until" and op == "add_series":     # empty: it goes on, as he said "going forward"
            continue
        if bool(c[key]) != (key in need):
            raise ParamError(f"{op} doesn't fit {key}")
    if op in ("end_series", "move") and len(days) != 1:
        raise ChangeRefusal("that takes exactly one date")
    if op == "end_series" and c["days"] and not _DAY_NAMES.fullmatch(c["days"]):
        raise ChangeRefusal("I couldn't read those days of the week")
    if "start" in need:
        day_ok = op in ("add", "move")
        if not (_change_time(c["start"], day_ok=day_ok) and _change_time(c["end"], day_ok=day_ok)):
            raise ChangeRefusal("I couldn't read those times; they need a time zone and whole minutes")
        if _change_date(c["start"]) != _change_date(c["end"]):
            raise ChangeRefusal("the start and end have to be both days or both times")
        start, end = datetime.fromisoformat(c["start"]), datetime.fromisoformat(c["end"])
        if end < start or (end == start and "T" in c["start"]):
            raise ChangeRefusal("the end has to be after the start")
    if op == "add_series":
        if not _DAY_NAMES.fullmatch(c["days"]) or (c["until"] and not _change_date(c["until"])):
            raise ChangeRefusal("I couldn't read the days or the last date of that series")
        if "T" not in c["start"]:
            raise ChangeRefusal("a series needs a start and end time")
        if ("MO", "TU", "WE", "TH", "FR", "SA", "SU")[start.weekday()] not in c["days"]:
            raise ChangeRefusal("the first day of that series isn't one of its days of the week")
        if c["until"] and datetime.fromisoformat(c["until"]).date() < datetime.fromisoformat(c["start"]).date():
            raise ChangeRefusal("that series would end before it starts")
        if datetime.fromisoformat(c["end"]) - datetime.fromisoformat(c["start"]) > timedelta(hours=24):
            raise ChangeRefusal("one day of a series can't run longer than 24 hours")


def from_cain(params: dict) -> dict:
    """A change Cain built, as the rest reads it, where an all-day `end` is his last day. Cain reads calendars, which
    give the day after instead, so an `end` past the first day could be either: he names `last_day`, and an `end`
    alone is turned back before anything is read or kept, so the same message can be handed over again."""
    if not isinstance(params.get("changes"), list):
        return params
    out = []
    for c in params["changes"]:
        c = dict(c) if isinstance(c, dict) else c
        if isinstance(c, dict) and c.get("last_day") == "":
            del c["last_day"]
        if isinstance(c, dict):
            start, end, fits = str(c.get("start")), str(c.get("end")), c.get("op") in ("add", "move")
            if "last_day" in c:
                if not (fits and _change_date(start)):
                    raise LastDay("last_day goes only with an all-day add or move, beside its first day in start")
                c["end"] = c.pop("last_day")
            elif fits and _change_date(start) and _change_date(end) and start != end:
                raise LastDay("an all-day event over more than one day needs last_day, the last day itself (a "
                              "stay's check-out day), not end, which calendars give as the day after")
        out.append(c)
    return {**params, "changes": out}


def _runs_change(c: dict, days: list[str]) -> None:
    """Harness 0.25.0: Harness's own school-run blocks on his Gmail calendar taken off by a rule, not by dates: every
    one on a day after `dates` (one date), up to `until` when given, but those `days` keeps (KEEP_RUNS). It counts as
    one change toward MAX_CHANGES however many blocks it finds (change_dates); the card lists each of them."""
    if c["calendar"] != "gmail":
        raise ChangeRefusal("Harness's school-run blocks are only on your Gmail calendar")
    if len(days) != 1:
        raise ChangeRefusal("that takes exactly one date, the day after which the blocks come off")
    for key in ("start", "end", "location"):
        if c[key]:
            raise ParamError(f"remove_runs doesn't fit {key}")
    if c["until"] and (not _change_date(c["until"]) or c["until"] < days[0]):
        raise ChangeRefusal("I couldn't read the last day for that")
    if c["days"] and not KEEP_RUNS.fullmatch(c["days"]):
        raise ChangeRefusal("I couldn't read which school runs to keep")


_NEEDS = {"remove": ("dates",), "remove_runs": ("dates", "until", "days"), "end_series": ("dates", "days"),
          "move": ("dates", "start", "end"),
          "add": ("start", "end"), "add_series": ("start", "end", "days", "until", "every"),
          "rule": ("kind",)}


_LOAD_BEARING = ("calendar", "op", "title", "dates", "start", "end", "days", "kind")


def _sound(key: str, value: str) -> bool:
    """A load-bearing field as the model wrote it, well formed: a repair never makes one so."""
    if key == "calendar":
        return value in ("family", "gmail")
    if key == "dates":
        return all(DATE_RE.fullmatch(x) for x in value.split(","))
    if key in ("start", "end"):
        try:
            datetime.fromisoformat(value)
        except ValueError:
            return False
        return True
    return True


def repair_fields(output) -> tuple[dict | None, list[str]]:
    """A calendar change whose shape is off only in fields that can't change what it does: a field
    its op doesn't use filled in, a cosmetic one (its location, the summary) left out or null, a key
    that isn't one. Those are made empty or dropped, and the result is parsed again like any reply,
    with the fields it touched named, for the card. What it does (the calendar, the op, the event's
    title and days, its start and end, the days a series repeats on, a rule's kind) is never filled
    in or reshaped: if one of those its op uses is missing or malformed, there's no repair and the
    one retry runs (Nov 15: a message with two changes failed twice on the reply's shape).
    (None, []): nothing to repair, or nothing it may."""
    if not isinstance(output, dict) or output.get("type") != "proposal" \
            or output.get("effect_type") != CALENDAR_CHANGE:
        return None, []
    params = output.get("params")
    changes = params.get("changes") if isinstance(params, dict) else None
    if not isinstance(changes, list) or not changes:
        return None, []
    fixed, touched = [], []
    for c in changes:
        if not isinstance(c, dict) or not isinstance(c.get("op"), str) or c["op"] not in _NEEDS:
            return None, []
        needs = set(_NEEDS[c["op"]])
        if c["op"] == "rule" and c.get("kind") == "runs":
            needs.add("days")                    # 0.26.0: the school-runs rule itself
        bearing = {k for k in _LOAD_BEARING if k in ("calendar", "op", "title") or k in needs}
        if c["op"] in ("end_series", "remove_runs"):
            bearing.discard("days")              # empty: every day of the week, or nothing kept
        for key in bearing:
            v = c.get(key)
            if not isinstance(v, str) or not v or v != v.strip() or not _sound(key, v):
                return None, []
        keep = needs | {"calendar", "op", "title", "location"}
        one = {}
        for key in sorted(_CHANGE_KEYS | {"kind", "every"}):
            v = c.get(key)
            if key in bearing:
                one[key] = v
                continue
            was = v
            if v is None or key not in keep:
                v = ""
            if isinstance(v, (int, float)) and not isinstance(v, bool) and key == "every":
                v = str(int(v))
            if not isinstance(v, str):
                return None, []
            v = v.strip()
            if key in c and v != was:            # an optional key left out is no repair
                touched.append(key)
            one[key] = v
        touched += [k for k in c if k not in one]
        fixed.append(one)
    out = {k: output[k] for k in ("type", "effect_type", "summary") if k in output}
    if not isinstance(out.get("summary"), str) or not out["summary"].strip():
        out["summary"] = "calendar change"
        touched.append("summary")
    out["params"] = {"changes": fixed}
    if out == output:
        return None, []
    return out, sorted(set(touched))


def repair(output) -> dict | None:
    return repair_fields(output)[0]


def too_many_words(count: int, most: int = MAX_CHANGES) -> str:
    """0.24.7, round 1: the limit counts each date, so a set of 13 dates is refused whole, never cut short."""
    return (f"that's {count} dates in one message, and one message can change at most {most}, each date counted "
            f"on its own. Two messages will do it: the first {most} dates in one, the rest in the next")


def change_dates(c: dict) -> int:
    """How many dates one change counts for toward MAX_CHANGES: each date of a removal, one for anything else. A
    removal of Harness's own school-run blocks by a rule (remove_runs, 0.25.0) is one change however many dates it
    finds: it names no dates, and its card lists every one."""
    if c.get("op") == "remove":
        return max(1, len([x for x in str(c.get("dates", "")).split(",") if x]))
    return 1


def _changes_shape(p: dict) -> str | None:
    if not p["changes"]:
        raise ChangeRefusal("I couldn't tell what to change")
    for c in p["changes"]:
        _one_change(c)
    if len(p["changes"]) > 1 and any(c["op"] == "rule" and c.get("kind") == "runs" for c in p["changes"]):
        # 0.26.1: his school-runs rule goes on its own card, so its Undo (which checks the rule's revision for the
        # whole change) never leaves another step of the same change without one.
        raise ChangeRefusal("which school runs go on ahead is set on its own, not with other changes. Ask for it "
                            "in a message of its own")
    count = sum(change_dates(c) for c in p["changes"])
    if count > MAX_CHANGES:
        raise ChangeRefusal(too_many_words(count))
    return None


def _future(params: dict) -> str | None:
    # Evaluated by the executor against its own clock at execution time.
    return None


REGISTRY: dict[str, EffectDef] = {
    "calendar_hold": EffectDef(
        name="calendar_hold",
        min_stage="S2",
        reversible=True,
        ttl_s=12 * 3600,
        reviewer_required=False,
        params={
            "start": Param("datetime"),
            "duration_min": Param("int", minimum=15, maximum=480),
        },
        # The model never chooses where or what: one calendar the harness
        # created (scope calendar.app.created makes Google enforce it), a
        # non-sensitive title, no attendees, no recurrence.
        fixed={"calendar": "harness-created", "title": "Reserved",
               "attendees": (), "recurrence": ()},
        undo="delete the event by its id within 24 h",
        idempotency=("event id derived from the effect id; before any retry, "
                     "look the event up by id; a re-create after an undo gets "
                     "a new id because deleted ids leave a tombstone"),
    ),
    # Work-hours mirror (workmirror.py, decided 2026-10-08). Built only by
    # the controller from his configured rules, from a reconcile of the plan
    # against the live copies; each card's tap approves its exact operations.
    # A model can't propose it. His own events are never edited.
    "work_mirror_copy": EffectDef(
        name="work_mirror_copy",
        min_stage="S2",
        reversible=True,
        ttl_s=72 * 3600,
        reviewer_required=False,
        params={
            "op": Param("str", pattern=r"add|update|delete"),
            "event_id": Param("str", pattern=r"m1[0-9a-v]{20,120}"),
            "start": Param("datetime", required=False),
            "end": Param("datetime", required=False),
            "title": Param("str", required=False, max_len=200),
        },
        # The attendee is his configured work address, filled in by the
        # executor from config at execution time, never from params.
        fixed={"calendar": "harness-created", "visibility": "private",
               "attendees": ("config:work_mirror.work_address",), "recurrence": (),
               # Notifications stay on their own side (his rule, 2026-10-08):
               # no email to a Google work guest (externalOnly still emails a
               # non-Google calendar, which needs it to get the event at all),
               # and no reminders on the copy, so his personal devices don't
               # buzz twice. The work side stays quiet by his work calendar's
               # "notify only if I responded Yes or Maybe" with the invite left
               # unanswered; the organizer can't set a guest's reminders.
               "conference": None, "send_updates": "externalOnly", "transparency": "opaque",
               "description": "", "location": "", "reminders": (),
               "reminders_use_default": False,
               "guests_can_invite_others": False, "guests_can_see_other_guests": False},
        undo="delete the copy by its id; a Google work calendar drops it without an email",
        idempotency=("event id comes from the plan (hash of source and occurrence id); "
                     "insert with that id. On a conflict, GET it: confirmed and matching "
                     "means done; cancelled (a tombstone left by an earlier undo) means "
                     "patch it back to confirmed with these fields, never 'already done'"),
        origin="controller",
        shape=_mirror_shape,
    ),
    # One event on iCloud Family (family_add.py, caldav.py). A model may propose
    # it; the title, times and location are all it can say. Being registered
    # at S1 lets it be proposed, not done: it also needs his own switch on, and
    # a tap on its card until he has said otherwise after the bake-in.
    FAMILY_ADD: EffectDef(
        name=FAMILY_ADD,
        min_stage="S1",
        reversible=True,
        ttl_s=12 * 3600,
        reviewer_required=False,
        params={
            "title": Param("str", max_len=200),
            "start": Param("datetime"),
            "end": Param("datetime"),
            "location": Param("str", required=False, max_len=200),
        },
        fixed={"calendar": "Family", "marker": "X-HARNESS-OWNED", "attendees": (),
               "organizer": None, "alarms": (), "recurrence": ()},
        undo="delete that event, once, if its ETag is still the one the harness wrote",
        idempotency=("uid derived from the effect id and PUT with If-None-Match: *, so a "
                     "repeat is refused by the server and can't be a second event; "
                     "a lost response is reported as unknown and never retried"),
        shape=_family_shape,
    ),
    # What he asks to change on Family or Gmail (calendar_change.py). A model says what he
    # said: which calendar, which days, what it's called. Plain code finds the event on a
    # fresh read. Off until the add-on's option is on; then no tap, by his word on Nov 5, 2026,
    # except for text that may be pasted. Fixed in code: no attendee, no alarm.
    CALENDAR_CHANGE: EffectDef(
        name=CALENDAR_CHANGE,
        min_stage="S1",
        reversible=True,
        ttl_s=12 * 3600,
        reviewer_required=False,
        params={"changes": Param("list", maximum=MAX_CHANGES)},
        fixed={"calendars": ("Family", "his Gmail calendar"), "attendees": (), "organizer": None,
               "alarms": "his own defaults", "send_updates": "none"},
        undo="put each event back as it was read, unless someone has changed it since",
        idempotency=("a change to an event carries the version just read; a new event's id is "
                     "fixed per request; a lost answer is reported as unknown and never retried"),
        shape=_changes_shape,
    ),
    # Keeping Family true to the Gmail calendar (family_copy.py). Built only by plain
    # code, with no tap, after he turned it on by entering his name. A model can't
    # propose it. It carries fixed words and times, never text from Gmail, and it
    # changes only its own copies and plain one-offs of his it took over.
    "family_copy_sync": EffectDef(
        name="family_copy_sync",
        min_stage="S1",
        reversible=True,
        ttl_s=0,
        reviewer_required=False,
        params={},
        fixed={"calendar": "Family", "marker": "X-HARNESS-OWNED", "attendees": (),
               "organizer": None, "alarms": (), "recurrence": ()},
        undo="delete it on the calendar; a copy removed by anyone is not put back",
        idempotency="uid fixed per copy, PUT with If-None-Match: * or If-Match, so no doubles",
        origin="controller",
    ),
    # Keeping his Gmail calendar true to Family, for the events he named in the add-on's
    # settings (family_gmail.py). Built only by plain code, with no tap. A model can't
    # propose it. It carries the title he set and times, and changes only its own blocks.
    "family_gmail_sync": EffectDef(
        name="family_gmail_sync",
        min_stage="S1",
        reversible=True,
        ttl_s=0,
        reviewer_required=False,
        params={},
        fixed={"calendar": "his Gmail calendar", "marker": "harness=family_gmail", "attendees": (),
               "reminders": (), "recurrence": (), "send_updates": "none", "visibility": "private"},
        undo="delete it on the calendar; a block removed by anyone is not put back",
        idempotency="event id fixed per block, with If-Match on a change, so no doubles",
        origin="controller",
    ),
}


def lookup(effect_type: str, stage_at_least: Callable[[str], bool], *,
           origin: str = "model") -> EffectDef:
    d = REGISTRY.get(effect_type)
    if d is None:
        raise ParamError(f"unknown effect type {effect_type!r}")
    if d.origin != origin:
        # A model that names a controller-only effect gets the same answer
        # as one that names an effect that doesn't exist.
        raise ParamError(f"unknown effect type {effect_type!r}")
    if not stage_at_least(d.min_stage):
        raise ParamError(f"{effect_type} is not enabled before {d.min_stage}")
    return d

"""The daily digest: plain code, fixed time, fixed shape. No model.

It exists to prove function, not presence. A digest that says "Clear"
is a claim backed by evidence -- every input it depends on reported in
on time, nothing is waiting on him, nothing failed, the canary job made
it through the real model path. If any of that is unknown, the digest
says so. Unknown is never rendered as "nothing needs you."

Three states:
  Clear              inputs fresh · 0 need you · 0 failures
  Decision needed    at most three waiting items, oldest first
  Attention needed   a stale input, a failure, a dead canary, a low
                     balance -- each named, with since-when

After the state, today's calendar (S1): all-day items, then timed ones,
overlaps marked. A calendar not read today is said to be unread, never
shown as an empty day.

He is not the liveness monitor. If a digest does not arrive at all, the
external watchdog notices, not him.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from .render import escape, model_text, since_words



@dataclass(frozen=True)
class InputCoverage:
    name: str
    last_success: datetime | None
    max_age: timedelta
    error: str = ""          # the last failure, said with it
    failing: bool = False    # down, and not a single blip: named even before it's stale
    key: str = ""            # the ledger input it stands for, if any: Digest.named says it was named


@dataclass(frozen=True)
class Agenda:
    """Today's calendar as read. `read` < `configured` means some
    calendars weren't read today; `read` == 0 means nothing is known."""
    occurrences: list
    unreadable: int
    read: int
    configured: int
    labels: bool = False     # name the calendar on each line (several calendars)


@dataclass(frozen=True)
class Waiting:
    summary: str
    since: datetime


@dataclass(frozen=True)
class Digest:
    state: str           # "clear" | "decision" | "attention"
    text: str
    facts: dict = field(default_factory=dict)
    named: tuple = ()    # the ledger inputs it named as not working (inputs.Watch.digest_sent)
    # Review round 1 of pull request 185: the copy Cain folds into his morning message, its waiting lines with no
    # event title (waiting.cain_digest_line); None when it names no waiting request by title (daily.deliver).
    cain_text: str | None = None


def _ago(now: datetime, then: datetime) -> str:
    s = int((now - then).total_seconds())
    if s < 3600:
        return f"{max(1, s // 60)}m"
    if s < 86400:
        return f"{s // 3600}h"
    return f"{s // 86400}d"


def compose(*, now: datetime, tz: str, inputs: list[InputCoverage],
            waiting: list[Waiting], failures: list[str],
            low_balance: list[str], canary_ok: bool | None,
            config_unchanged_since: datetime | None,
            canary_notes: list[str] = (), notes: list[str] = (),
            agenda: Agenda | None = None, extra: list[str] = ()) -> Digest:
    """`extra`: informational lines appended after the agenda. They never
    count as a problem and never change the state (the mirror's shadow line)."""
    local = ZoneInfo(tz)
    problems: list[str] = []
    named: list[str] = []
    # One shape for every input (inputs.py too): "{name}: not working since {when}; {reason}".
    for c in sorted(inputs, key=lambda c: c.name):
        why = f"; {c.error}" if c.error else ""
        if c.last_success is None:
            problems.append(f"{c.name}: not read yet{why}")
        elif now - c.last_success > c.max_age or c.failing:
            problems.append(f"{c.name}: not working since {since_words(c.last_success, now, tz)}{why}")
        else:
            continue
        if c.key:
            named.append(c.key)
    if agenda is not None and agenda.read < agenda.configured:
        problems.append(f"calendar: {agenda.configured - agenda.read} of {agenda.configured} "
                        "not read today")
    if agenda is not None and agenda.unreadable:
        problems.append(f"calendar: {agenda.unreadable} event(s) I couldn't read, so they aren't "
                        "listed below")
    if canary_ok is None:
        problems.append("canary: did not run")
    elif canary_ok is False:
        problems += list(canary_notes) or ["canary: failed"]
    problems += [f"failed: {f}" for f in failures]
    problems += list(notes)
    problems += [f"low balance: {b}" for b in low_balance]
    if config_unchanged_since is None:
        problems.append("config: changed or unverified")

    waits = sorted(waiting, key=lambda w: w.since)
    # Every one, never "and N more": a count he can't open is no use to him.
    wait_lines = [f"{i}. {escape(w.summary)} (waiting {_ago(now, w.since)})"
                  for i, w in enumerate(waits, 1)]

    facts = {"problems": len(problems), "waiting": len(waits),
             "failures": len(failures)}
    tail: list[str] = []
    if agenda is not None and agenda.configured:
        tail = [""] + agenda_lines(agenda, now=now, local=local)
        facts["events"] = len(agenda.occurrences)
        facts["calendars_read"] = agenda.read
    since = (config_unchanged_since.astimezone(local).strftime("%b %-d")
             if config_unchanged_since else "unverified")
    info = [escape(x) for x in extra if x]
    if info:
        tail += [""] + info

    if problems:
        body = ["<b>Attention needed</b>"] + [f"• {escape(p)}" for p in problems]
        if wait_lines:
            body += ["", f"<b>Waiting on you ({len(waits)})</b>"] + wait_lines
        return Digest("attention", "\n".join(body + tail), facts, tuple(named))
    if waits:
        body = [f"<b>Decision needed</b> · {len(waits)} waiting"] + wait_lines
        return Digest("decision", "\n".join(body + tail), facts, tuple(named))
    text = (f"Clear · inputs fresh · 0 need you · 0 failures · "
            f"config unchanged since {since}")
    return Digest("clear", "\n".join([text] + tail), facts, tuple(named))


def _t(dt: datetime, local: ZoneInfo) -> str:
    return dt.astimezone(local).strftime("%-I:%M %p")


def _short(label: str) -> str:
    # An address's local part, dots as spaces: "first.last" would otherwise
    # be defanged into "first[.]last" as if it were a link.
    name = label.split("@", 1)[0].replace(".", " ") if "@" in label else label
    return name[:20]


# Titles that don't say what an event is.
_NO_TITLE = frozenset({"(no title)", "(work item, title not kept)", "busy"})


def _title(o) -> str:
    return " ".join(o.summary.casefold().split())


def _in_utc(o):
    """Two times of one zone compare by the clock on the wall, which says 1:15 twice when clocks go back."""
    if o.all_day:
        return o
    return replace(o, start=o.start.astimezone(timezone.utc), end=o.end.astimezone(timezone.utc))


def _same(p, q) -> bool:
    """One event on two calendars: the same times and id, or, when one has no id, whole title."""
    if p.calendar == q.calendar or (p.all_day, p.start, p.end) != (q.all_day, q.start, q.end):
        return False
    if p.uid and q.uid:
        return p.uid == q.uid
    return _title(p) == _title(q) and _title(p) not in _NO_TITLE


def _once(occurrences: list) -> list[list]:
    """The day's events in order, each with its copies: first the one with a title, then one that
    takes his time. An event's copies with its id are found first, so one with none joins them all."""
    events: list[list] = []
    for o in sorted(occurrences, key=lambda o: not o.uid):
        for copies in events:
            if any(_same(o, c) for c in copies) and all(o.calendar != c.calendar for c in copies):
                copies.append(o)
                break
        else:
            events.append([o])
    place = {id(o): i for i, o in enumerate(occurrences)}
    events.sort(key=lambda copies: min(place[id(c)] for c in copies))
    return [sorted(copies, key=lambda c: (_title(c) in _NO_TITLE, c.transparent)) for copies in events]


def agenda_lines(a: Agenda, *, now: datetime, local: ZoneInfo) -> list[str]:
    """Plain code, no model. Unknown is never rendered as an empty day."""
    head = "<b>Today</b>"
    if a.read < a.configured:
        head += f" · from {a.read} of {a.configured} calendars"
    if a.read == 0:
        return [head, "Calendar not read today, so I can't say what's on it."]
    if not a.occurrences:
        return [head, "Nothing on the calendar." if a.read == a.configured
                else "Nothing on the calendars I could read."]
    day_start = datetime.combine(now.astimezone(local).date(), datetime.min.time(),
                                 tzinfo=local)
    events = _once([_in_utc(o) for o in a.occurrences])
    names = {id(copies[0]): ", ".join(model_text(_short(c.calendar)) for c in copies) for copies in events}
    timed = [copies[0] for copies in events if not copies[0].all_day]
    clash: set[int] = set()
    # He's busy when any copy takes his time, whichever one's title is said.
    busy = [(i, [o for o in copies if not o.transparent])
            for i, copies in enumerate(c for c in events if not c[0].all_day) if copies[0].end > copies[0].start]
    for x in range(len(busy)):
        for y in range(x + 1, len(busy)):
            (i, ps), (j, qs) = busy[x], busy[y]
            if any(p.start < q.end and q.start < p.end for p in ps for q in qs) \
                    and not any(p.uid == q.uid != "" and p.calendar != q.calendar for p in ps for q in qs):
                clash.update((i, j))
    lines = []
    whole = [copies[0] for copies in events if copies[0].all_day]
    if whole:
        lines.append(" · ".join(["All day"] + [model_text(o.summary) + (f" ({names[id(o)]})" if a.labels else "")
                                                 for o in whole]))
    for i, o in enumerate(timed):
        if o.start < day_start:
            when = f"until {_t(o.end, local)}"
        elif o.end.astimezone(local).date() > day_start.date() and o.end > o.start:
            when = f"{_t(o.start, local)} to {o.end.astimezone(local):%a} {_t(o.end, local)}"
        elif o.end <= o.start:
            when = _t(o.start, local)
        else:
            when = f"{_t(o.start, local)}–{_t(o.end, local)}"
        line = f"<b>{when}</b> {model_text(o.summary)}"
        if a.labels:
            line += f" · {names[id(o)]}"
        if i in clash:
            line += " ⚠ overlaps"
        lines.append(line)
    return [head] + lines                  # all of the day, never "and N more"

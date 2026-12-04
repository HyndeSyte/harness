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

That full text is Cain's (Digest.text, "detail" on keeper.sh digest). What
he sees on his phone is Digest.owner (0.26.3, Nov 27: "This digest is not
digestible"): the shape of Cain's Today section and nothing else. One line
per timed event, its start in bold, as each calendar has it (Harness's Family
copy of his own event marked "(Family copy)"); all-day items on one small line;
a line for early tomorrow (and one for automatic blocks that need him, when a
source gives any: none does since 0.24.6's no-cards rule); then a
plain line for each real problem (a clash, a change that didn't go through, a
calendar not read), past three the clashes on one line, and a long day in
parts marked "1 of 2", "2 of 2".

He is not the liveness monitor. If a digest does not arrive at all, the
external watchdog notices, not him.
"""
from __future__ import annotations

import html
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from .render import clock_words, escape, model_text, since_words, units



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
    # Third round: the positions in `occurrences` of the events on Family that are Harness's copies
    # of his own events, by its record (ours, or his own it took over): marked "(Family copy)".
    copies: frozenset = frozenset()
    name: str = ""           # his first name: "Dane - AC" on Family is his AC
    early: tuple = ()        # tomorrow's timed events starting before 9 AM, copies left out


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
    owner_parts: tuple = ()   # what he sees, one message or two (owner_parts); `text` is Cain's alone

    @property
    def owner(self) -> str:
        """His digest as one text (the add-on page): its messages, a blank line apart."""
        return "\n\n".join(self.owner_parts)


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
            agenda: Agenda | None = None, extra: list[str] = (),
            asked_failures: list[str] | None = None, blocks: list[str] = (),
            sends: list[str] = ()) -> Digest:
    """`extra`: informational lines appended after the agenda. They never
    count as a problem and never change the state (the mirror's shadow line).
    `asked_failures`: the changes he asked for that didn't go through, for his own
    digest (all of `failures` when not given); the rest of `failures` is Cain's.
    `blocks`: the automatic blocks that need his action, named on one line of his digest.
    `sends` (third round): the last digest's messages that didn't reach him, Cain's lines alone."""
    local = ZoneInfo(tz)
    parts = _owner(agenda, now=now, local=local,
                   failures=list(failures if asked_failures is None else asked_failures),
                   blocks=list(blocks))
    owner = tuple(parts)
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
    problems += list(sends)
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
        return Digest("attention", "\n".join(body + tail), facts, tuple(named), owner)
    if waits:
        body = [f"<b>Decision needed</b> · {len(waits)} waiting"] + wait_lines
        return Digest("decision", "\n".join(body + tail), facts, tuple(named), owner)
    text = (f"Clear · inputs fresh · 0 need you · 0 failures · "
            f"config unchanged since {since}")
    return Digest("clear", "\n".join([text] + tail), facts, tuple(named), owner)


def _t(dt: datetime, local: ZoneInfo) -> str:
    return dt.astimezone(local).strftime("%-I:%M %p")


def _short(label: str) -> str:
    # An address's local part, dots as spaces: "first.last" would otherwise
    # be defanged into "first[.]last" as if it were a link.
    name = label.split("@", 1)[0].replace(".", " ") if "@" in label else label
    return name[:20]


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
    timed = [o for o in a.occurrences if not o.all_day]
    clash: set[int] = set()
    busy = [(i, o) for i, o in enumerate(timed) if not o.transparent and o.end > o.start]
    for x in range(len(busy)):
        for y in range(x + 1, len(busy)):
            (i, p), (j, q) = busy[x], busy[y]
            if p.start < q.end and q.start < p.end:
                clash.update((i, j))
    lines = []
    for o in [o for o in a.occurrences if o.all_day]:
        lines.append(f"All day · {model_text(o.summary)}" +
                     (f" · {model_text(_short(o.calendar))}" if a.labels else ""))
    for i, o in enumerate(timed):
        if o.start < day_start:
            when = f"until {_t(o.end, local)}"
        elif o.end.astimezone(local).date() > day_start.date() and o.end > o.start:
            when = f"{_t(o.start, local)} to {o.end.astimezone(local):%a} {_t(o.end, local)}"
        elif o.end <= o.start:
            when = _t(o.start, local)
        else:
            when = f"{_t(o.start, local)}–{_t(o.end, local)}"
        line = f"{when} {model_text(o.summary)}"
        if a.labels:
            line += f" · {model_text(_short(o.calendar))}"
        if i in clash:
            line += " ⚠ overlaps"
        lines.append(line)
    return [head] + lines                  # all of the day, never "and N more"


# -- his digest (0.26.3) -------------------------------------------------------------------------
# Nov 27, 7:47 AM, about the digest that went out on its own at 7:40: "This digest is not
# digestible." What he reads every day is Cain's Today section, so his digest is that shape:
#
#   **Today, Fri Nov 27**
#   • **8:00** AC
#   • **8:00** AC, Northwind Air Works
#   • **8:30** Dane + Chris
#   • **8:30** Coffee (Family copy)
#   • **1:00** Haircut with Robin
#   -# All day: Aunt Cindy birthday, Off work
#
#   8:00 AC and 8:30 Dane + Chris overlap: move one of them.
#
# then the plain lines for a real problem, each saying what to do. No status, no counts, no other
# days: all of that stays in Digest.text, for Cain.
#
# Third round (Nov 28, the smallest shape): no event is ever joined with another. Each calendar's
# line is said as that calendar has it, and the copy Harness keeps on Family of one of his events
# (by its record) is marked "(Family copy)". A clash is any overlap of two busy events he attends
# (his own, "<Name> - X" on Family, busy all-day items), but a run-over: an overlap of 10 minutes
# or less where neither event contains the other. A long day is marked "1 of 2", "2 of 2".

OWNER_LIMIT = 1800          # what he sees, per message, as Discord counts it
LINE_LIMIT = 400            # any one line, at most: so a part always holds several
MAX_PROBLEMS = 3            # beyond this the clashes fold into one line; nothing else is dropped
RUN_OVER = timedelta(minutes=10)
EARLY = 9                   # tomorrow before 9 AM is said today
ONE_PART_CUTS = (120, 64, 48, 40, 32)                 # titles shortened this far before a split
TITLE_CUTS = ONE_PART_CUTS + (26, 20, 16, 12, 8)      # and then, in two messages, further
PROBLEM_CUT = 240           # a failed change's line, at most
CONTINUED = "<b>Today, continued</b>"
MORE = "<i>continued below</i>"
COPY = " (Family copy)"
_EM_DASH = re.compile(r"\s*—\s*")
# Words a "Dane - Off Work" title says in title case that read as plain words: "Off work".
COMMON = frozenset("""off work day appointment appt school pickup drop dropoff lunch dinner breakfast
    coffee call meeting run practice birthday visit class lesson shift game trip party out home
    errands drive time session check service cleaning""".split())


@dataclass(frozen=True)
class _Item:
    start: object               # as read: a date for an all-day item, else a time
    span: tuple                 # (start, end) in UTC, for clashes (a daylight-saving day counts true minutes)
    title: str
    busy: bool
    all_day: bool


def _family() -> str:
    from .family import LABEL                               # "Family"
    return LABEL


def _bare(text: str) -> str:
    """Without emoji and the like: "Chris ☕️" -> "Chris"."""
    return "".join(ch for ch in text if unicodedata.category(ch) not in ("So", "Sk", "Cs", "Co", "Me", "Cc")
                   and ch not in "️︎‍").strip()


def _own(title: str, name: str) -> str | None:
    """"Dane - AC" -> "AC" when his name is Dane (an event that is his); None otherwise."""
    if not name:
        return None
    m = re.match(rf"\s*{re.escape(name)}\s+[-–—]\s+(.+)$", title, re.I | re.S)
    return m.group(1).strip() if m and m.group(1).strip() else None


def _plain_case(rest: str) -> str:
    words = rest.split(" ")
    return " ".join(w.lower() if k and w.lower() in COMMON and not w.isupper() else w
                    for k, w in enumerate(words))


def _clean(title: str, name: str) -> str:
    own = _own(title, name)
    text = _plain_case(own) if own is not None else title.strip()
    text = " ".join((_bare(text) or text).split())          # emoji off, one line
    return _EM_DASH.sub(", ", text)


def _family_own(o, name: str) -> bool:
    """A "<Name> - X" event on Family: his commitment."""
    return o.calendar == _family() and _own(o.summary, name) is not None


def _items(a: Agenda, local: ZoneInfo) -> list[_Item]:
    """One line per event as each calendar has it: never two joined."""
    out = []
    for k, o in enumerate(a.occurrences):
        copy = k in a.copies and o.calendar == _family()
        mine = _family_own(o, a.name)
        title = _clean(o.summary, a.name if o.calendar == _family() else "") + (COPY if copy else "")
        if o.all_day:
            span = tuple(datetime.combine(d, datetime.min.time(), tzinfo=local).astimezone(UTC)
                         for d in (o.start, o.end))
            busy = not o.transparent                        # a busy all-day item: a trip, a day booked
        else:
            span = (o.start.astimezone(UTC), o.end.astimezone(UTC))
            busy = not o.transparent or mine                # his own, or "<Name> - X" on Family
        # The copy is the same commitment as his own event: that one counts, so it never clashes with it.
        out.append(_Item(o.start, span, title, busy and not copy and span[1] > span[0], o.all_day))
    return out


def _clash(p: _Item, q: _Item) -> bool:
    """Two busy events he attends at once. Any overlap is a clash, but a run-over: an overlap of 10
    minutes or less where neither event contains the other."""
    (ps, pe), (qs, qe) = p.span, q.span
    if not (p.busy and q.busy) or not (ps < qe and qs < pe):
        return False
    if (ps <= qs and qe <= pe) or (qs <= ps and pe <= qe):        # one contains the other
        return True
    return min(pe, qe) - max(ps, qs) > RUN_OVER


def _cut(title: str, cut: int | None) -> str:
    return title if cut is None or len(title) <= cut else title[:cut - 1].rstrip(" ,") + "…"


def _shown(text: str) -> int:
    from .discord_chat import to_markdown                   # what Discord shows, as it counts it
    return units(to_markdown(text))


def _capped(line: str) -> str:
    """Any one line at most LINE_LIMIT as shown: past it, its plain words cut (never mid-markup)."""
    if _shown(line) <= LINE_LIMIT:
        return line
    words = html.unescape(re.sub(r"<[^>]+>", "", line))
    while words and _shown(escape(words) + "…") > LINE_LIMIT:
        words = words[:max(len(words) - max(len(words) // 8, 1), 0)]
    return escape(words.rstrip()) + "…"


def _plural(n: int, one: str, many: str) -> str:
    return one if n == 1 else many


def owner_parts(a: Agenda | None, *, now: datetime, local: ZoneInfo,
                failures: list[str] = (), blocks: list[str] = ()) -> list[str]:
    """His digest, plain code: one message, or two (each marked) when the day is too long for one."""
    return _owner(a, now=now, local=local, failures=failures, blocks=blocks)


def owner_text(a: Agenda | None, *, now: datetime, local: ZoneInfo, failures: list[str] = (),
               blocks: list[str] = ()) -> str:
    return "\n\n".join(owner_parts(a, now=now, local=local, failures=failures, blocks=blocks))


def _owner(a: Agenda | None, *, now: datetime, local: ZoneInfo,
           failures: list[str] = (), blocks: list[str] = ()) -> list[str]:
    today = now.astimezone(local)
    head = f"<b>Today, {today:%a %b} {today.day}</b>"
    if a is None or not a.configured:
        return [head + "\nNo calendar is set up yet."]
    if a.read == 0:
        return [head + "\nYour calendars weren't read today, so I can't say what's on them."]
    day_start = datetime.combine(today.date(), datetime.min.time(), tzinfo=local)
    items = _items(a, local)
    timed = [i for i in items if not i.all_day]
    all_day = [i for i in items if i.all_day]

    def when(i: _Item) -> str:
        if i.all_day:
            return "All day"
        start = i.start.astimezone(local)
        if i.start < day_start:                             # started before today, runs into it
            return clock_words(start, suffix=True)
        return clock_words(start)

    def since(i: _Item) -> str:
        if i.all_day or i.start >= day_start:
            return ""
        day = i.start.astimezone(local).date()
        return (" (since yesterday)" if day == today.date() - timedelta(days=1)
                else f" (since {day:%a %b} {day.day})")

    clashes = [(p, q) for x, p in enumerate(items) for q in items[x + 1:] if _clash(p, q)]
    others = [model_text(_cut(_EM_DASH.sub(", ", " ".join(f.split())), PROBLEM_CUT))
              for f in failures if f.strip()]
    others = [f[:1].upper() + f[1:] for f in others]       # what he asked for, when, what came of it
    if a.read < a.configured:
        others.append(f"{a.configured - a.read} of {a.configured} calendars weren't read today, so this "
                      "list may be missing events.")
    if a.unreadable:
        others.append(f"{a.unreadable} {_plural(a.unreadable, 'event', 'events')} couldn't be read, so "
                      f"{_plural(a.unreadable, 'it is', 'they are')} not listed.")

    def problems(cut: int) -> list[str]:
        lines = [f"{when(p)} {model_text(_cut(p.title, cut))} and {when(q)} {model_text(_cut(q.title, cut))} "
                 "overlap: move one of them." for p, q in clashes]
        if len(lines) <= 1 or len(lines) + len(others) <= MAX_PROBLEMS:
            return lines + others
        room = MAX_PROBLEMS - len(others)
        keep = max(room - 1, 0)
        rest = clashes[keep:]
        times = []
        for p, q in rest:                                   # when each one starts to clash
            t = when(max(p, q, key=lambda i: i.span[0]))
            if t not in times:
                times.append(t)
        word = "more clashes" if keep else "clashes"
        return lines[:keep] + [f"{len(rest)} {word}: {', '.join(times)}. Move one event of each."] + others

    def lines(cut: int) -> list[str]:
        body = [f"• <b>{when(i)}</b> {model_text(_cut(i.title, cut))}{since(i)}" for i in timed]   # every one
        if not items:
            body.append("Nothing on the calendar." if a.read == a.configured
                        else "Nothing on the calendars I could read.")
        names, row = [model_text(_cut(i.title, cut)) for i in all_day], []
        for k, x in enumerate(names):                       # one small line, several when it's long
            row.append(x)
            if k + 1 == len(names) or _shown(f"<small>All day: {', '.join(row + [names[k + 1]])}</small>") > LINE_LIMIT:
                body.append(f"<small>All day: {', '.join(row)}</small>")
                row = []
        if a.early:
            body.append("Early tomorrow: " + ", ".join(
                f"{clock_words(o.start.astimezone(local), suffix=True)} {model_text(_cut(_clean(o.summary, a.name), cut))}"
                for o in a.early))
        if blocks:
            body.append("Automatic blocks that need you: " + ", ".join(model_text(_cut(b, cut)) for b in blocks)
                        + ". Each has its own card; tap a button only if one is wrong.")
        said = problems(cut)
        if said:
            body += [""] + said
        return [_capped(x) for x in body]

    def one(cut: int) -> list[str]:
        return ["\n".join([head] + lines(cut))]

    def split(cut: int) -> list[str]:
        mark = " · 9 of 9"                                  # room for the marks, whatever they say
        groups, cur = [], []
        for line in lines(cut):                             # split only between two lines
            if not cur and line == "":
                continue
            if cur and _shown("\n".join([head + mark] + cur + [line, MORE])) > OWNER_LIMIT:
                groups.append(cur)
                cur = [] if line == "" else [line]
                continue
            cur.append(line)
        if cur:
            groups.append(cur)
        n = len(groups)
        return ["\n".join([(head if k == 1 else CONTINUED) + f" · {k} of {n}"] + g + ([MORE] if k < n else []))
                for k, g in enumerate(groups, 1)]

    def fits(parts: list[str]) -> bool:
        return all(_shown(p) <= OWNER_LIMIT for p in parts)

    for cut in ONE_PART_CUTS:
        parts = one(cut)
        if fits(parts):
            return parts
    for cut in TITLE_CUTS:
        parts = split(cut)
        if len(parts) <= 2:
            return parts
    return split(TITLE_CUTS[-1])                            # longer than two messages: every one, marked


def as_markdown(text: str) -> str:
    """His digest as Discord shows it: what Cain folds into his morning message, escaped the same way,
    so a title can't format or ping there either."""
    from .discord_chat import to_markdown
    return to_markdown(text)


def said(parts: list[str]) -> str:
    """keeper.sh digest's "said": his digest as Discord shows it, its messages a blank line apart, each
    already marked "1 of 2" when there are two."""
    return "\n\n".join(as_markdown(p) for p in parts)

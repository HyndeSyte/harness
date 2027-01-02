"""What of an email may leave the Pi for a model. Read here first, by code.

Mail from school or about a child (about_school, or a sender he lists) stays, unless it opens with a greeting that names a
group (many) and has no private word. That list can't be complete, so it's only the second lock; it holds his other mail only
until the children's names are given, or his own appointments would stay too. What names a child stays. Nothing goes without
a day that may be to come (ahead), and then only the subject and the email's own words (own).
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from . import school_dates as dates

AHEAD = timedelta(days=366)
_GONE = timedelta(days=60)            # a date with no year that was this lately is not next year's
_MAYBE = timedelta(days=31)           # how long a day that can't be told stays one that may be to come
_DAYS = "mon tue wed thu fri sat sun".split()

_FORWARD = re.compile(r"(?i)^\s*fwd?\s*:")
_FORWARDED = re.compile(r"(?i)^\W*(?:begin )?forwarded message\b")
# Where an HTML email marks its signature, or the older one it quotes.
_HTML_END = re.compile(r"(?i)<\w[^<>]*(?:gmail_(?:quote|signature)|yahoo_quoted|moz-(?:cite|signature)|divRplyFwdMsg|"
                       r"id=[\"']?signature|type=[\"']?cite)")
_RULE = re.compile(r"[-_=*.\s]*")       # a line that is blank or only a rule
_QUOTED = "Original message"           # the line `marked` puts above a quoted one
_STRUCK = re.compile(rb"(?i)<(?:s|strike|del)\b|line-through")
_HEADER = re.compile(r"(?i)^(?:from|to|cc|sent|date|subject|reply-to):\s")
_END = re.compile(r"(?i)^(?:[-_\s]*original message\b.*|on .{4,150}? wrote:.*)$")
_DISCLAIMER = re.compile(
    r"(?i)\bconfidentiality (?:notice|statement)|\bintended recipient|\b(?:received|sent) (?:to you )?(?:this .{0,40})?in error|"
    r"\bthis (?:e-?mail|message|communication|transmission)\b.{0,80}\b(?:confidential|privileged|intended (?:only|solely))")
_CLOSING = re.compile(r"(?i)^(?:(?:very |many |with |all )?(?:my |our |the )?(?:warm(?:ly|est)?|sincerely|best|kind|"
                      r"thanks|thank you|regards|respectfully|gratefully|gratitude|cheers|love|yours)\b"
                      r"(?:[\w ,!'\u2019-]|(?<=[^\W\d])\.){0,20})[,.!]?$")
# The words of the closing itself: any other on its line counts like one under it.
_THANKS = re.compile(r"(?i)\b(?:very|many|with|all|my|our|the|warm(?:ly|est)?|sincerely|best|kind|thanks?|you|regards|respectfully|"
                     r"gratefully|gratitude|cheers|love|yours|wishes|so|much|again|truly|and)\b")
_SAID = re.compile(r"[^\s.!?] (?:[^\s.!?]+ ){2}[^\s.!?]+[.!?]+(?:\s|$)")     # a sentence, not a name or a title
# A video call's link, number or passcode.
_CALL = re.compile(r"(?i)\b(?:zoom\.(?:us|com)|zoomgov\.com|meet\.google\.com|meet\.jit\.si|"
                   r"teams\.(?:microsoft|live)\.com|webex\.com|gotomeet\w*\.\w+|whereby\.com|bluejeans\.com)\b|"
                   r"\bpass ?(?:code|word)s?\b|\baccess code|\b(?:meeting|webinar|conference) (?:id|code|number)\b|"
                   r"\bzoom (?:id|code)\b|\b(?:one[- ]tap mobile|join by (?:phone|sip)|dial[- ]in)\b|\bpin\b.{0,12}\d{4}|"
                   r"\b\d{3}[ -]\d{4}[ -]\d{4}\b|,,\d{5,}")
_LABEL = re.compile(r"(?i)(?::|\b(?:is|code|id|number|pass ?word))\W*$")
_FULL = 60                            # a line this long, with no stop, goes on in the next
_LINK = re.compile(r"(?i)\b(?:https?://|www\.)\S+")
_ADDRESS = re.compile(r"(?<!\S)\S+@\S+")

# By its sender, subject or words. Not therapy alone: that can be his own.
_SCHOOL = re.compile(r"(?i)school|\b(?:k12|pa?ediatri\w*|(?:speech|occupational)\b.{0,30} (?:therap|patholog)\w+|iep|504 plans?|"
                     r"teachers?|classrooms?|homeroom|principal|students?|pupils?|learners?|homework|kindergarten|daycare|report cards?|parents?|families|your (?:child|children|son|daughter|kids?)|"
                     r"\d(?:st|nd|rd|th) grade|grade \d)\b")
_CHILD = re.compile(r"(?i)\b(?:child\w*|kids?|son|daughter|toddler)\b")
# "Dear Grade 2 families" and "Hi everyone in Room 4" name a group. "Dear parents" and "Hi all" may be to one child's two.
_GREETS = re.compile(r"(?i)^\W*(?:hi|hello|hey|dear|greetings|good (?:morning|afternoon|evening))\b")
_CLASS = (r"(?:grades? [\dk]\w*|\w+ grade|room \w+|class(?:room|es)?|(?:pre)?school\w*|kindergarten|team|troop|"
          r"(?-i:[A-Z]{3,4})(?= (?-i:[Ff]amilies)))")
_THEM = "(?:families|parents|students"
_MANY = re.compile(_GREETS.pattern + r",? (?:to )?(?:(?:all (?:our |the )?|(?:[\w&-]+ ){0,5}" + _CLASS + r" (?:[\w&-]+ )?)" + _THEM
                   + ")|(?:all )?" + _THEM + "|everyone|everybody|all) (?:of|in|from|at) (?:our |the )?(?:\\w+ )?" + _CLASS
                   + r")\s*(?:[,!.:\u2013\u2014-]|$)")
_PRIVATE = re.compile(
    r"(?i)\b(?:iep|504|absen\w+|(?<!your )attendance(?! days?\b)|tard(?:y|ies|iness)|truan\w+|"
    r"behind(?![- ](?:the|us|our|every|this|these|all)\b)|failing|failed|missing|struggl\w+|(?:test|low|his|her|their) scores?|"
    r"grades(?! ?[k\d])|report card|accommodations?|"
    r"tutor(?:ing|ed)|concern(?:s|ed)?|worr(?:y|ied|ies)|upset|cr(?:ied|ying)|fight(?:s|ing)?|fought|"
    r"bull(?:y|ied|ies|ying)|conduct|behaviou?rs?|behaviou?ral|disciplin\w*|evaluat\w+|"
    r"(?:his|her|their|\w+'s) (?:\w+ )?assessments?|assessment (?:results?|scores?)|"
    r"special education|suspen\w+|expel\w*|expulsion|detention|incidents?|counsel(?:or|ors|ing)?|custody|divorce\w*|overdue|past due|unpaid|owe[sd]?|your (?:son|daughter|child|student)|"
    r"confidential|private(?:ly)?|nurse|health|medic\w+|allerg\w+|ill|illness|sick|fever|lice|vomit\w*|rash|concussion|"
    r"injur\w+|hurt|hospital|doctor|diagnos\w+|therap\w+|vaccin\w+|immuni\w+|anxi\w+|disorders?|"
    r"disabilit\w+|neuro\w+|autis\w+)\b")
_OFF = re.compile(r"(?i)\b(?:cancel\w*|postpon\w*|reschedul\w*|scrapped|delay(?:s|ed)?|moved|there will be no|"
                  r"(?:it|this|that)(?: is|['\u2019]s) (?:now )?off|(?:call|put)(?:ed|ing|ting)? (?:\w+ ){0,3}off|"
                  r"(?:(?:won|isn|aren)['\u2019]t|will not|not|no longer) (?:be |going )?(?:meet(?:ing)?|held|tak(?:e|ing) place|happen(?:ing)?)|no longer on|"
                  r"(?:pushed|switched|changed) (?:back |up )?(?:to|until))\b")
# A day in words. A short weekday only with its capital: "sat" and "sun" are words too.
_SPOKEN = re.compile(
    r"(?i)\b(?:(?P<after>day after tomorrow)|(?P<tomorrow>tomorrow)|(?P<tonight>tonight|this (?:afternoon|evening))|"
    r"(?P<today>today|this morning)|(?P<open>(?:with)?in (?:the next )?(?:\d{1,3}|a|one|two|three|four|five|six|ten|thirty) (?:days?|weeks?)|"
    r"\d{1,2}[.-]\d{1,2}[.-](?:20)?\d\d|"
    r"(?:on|by|until|till?|before|after|through) the \d{1,2}(?:st|nd|rd|th)(?! (?:grade|floor)))|"
    r"(?P<which>(?:this|last|past|previous) (?:coming |past )?)?(?P<weekday>(?:mon|tues|wednes|thurs|fri|satur|sun)day|"
    r"(?-i:Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun))(?P<many>s)?(?!,? \d|,? (?:jan|feb|ma[ry]|apr|ju[nl]|aug|sep|oct|nov|dec)\w*\.? \d))\b")
# Words on when that give no day at all: he's told, since no model reads it, and so when something is off or moved (_OFF).
# "This week's newsletter" and "have a great weekend" say nothing on when.
_WEEKS = (r"\b(?:next|this|the coming) (?:coming )?(?:week(?:end)?|month)\b(?!['\u2019]s)|"
          r"\b(?:halloween|thanksgiving|christmas|new year|election day)\b")
_VAGUE = re.compile(r"(?i)\btoday\b(?!['\u2019]s)|" + _WEEKS)
_SOON = re.compile("(?i)" + _WEEKS)       # _VAGUE without a bare "today": soon() takes today from spoken(), with a time to come

# Any day in a line under a signature, also one gone by, or a month's name with a number. And what _OFF leaves to the readers.
_DAY = re.compile(rf"(?i)\b(?:{dates._WEEKDAY}|{dates._MONTH}[ .-]{{0,3}}\d{{1,2}}\b|\d{{1,2}}(?:st|nd|rd|th)?[ .-]{{0,3}}{dates._MONTH}|"
                  rf"of {dates._MONTH}|20\d\d-\d\d-\d\d\b|the \d{{1,2}}(?:st|nd|rd|th)\b(?! (?:grade|floor)))|"
                  r"\b(?:(?:is|are) (?:now )?off|no (?:school|class(?:es)?))\b")


def _undotted(text: str) -> str:
    """On one line, without the dots of "6 p.m. on Dec. 10"."""
    return dates._undotted(" ".join(text.split()))


def later(text: str, sent: datetime) -> bool:
    """Whether the text gives a time of day after it was sent, or one that may be."""
    return any(at == "?" or at > f"{sent:%H:%M}" for at in dates._times(_undotted(text)))


def spoken(text: str, sent: datetime) -> list[tuple[date, bool]]:
    """The days the text says in words, but not those gone by: the first day each can be, and whether it can only be that
    one. "This Monday" and "tomorrow" can; "Monday", "next Monday", "Mondays" and "in two days" may be another."""
    out, first, on = [], sent.date(), later(text, sent)
    for m in _SPOKEN.finditer(" ".join(text.split())):
        which = (m["which"] or "").lower()
        if m["today"] and not on or re.search("last|past|previous", which):
            continue
        days = 0 if m["today"] or m["tonight"] else 2 if m["after"] else 1
        if m["weekday"]:
            days = (_DAYS.index(m["weekday"].lower()[:3]) - first.weekday() - 1) % 7 + 1
        out.append((first + timedelta(days=days), not (m["open"] or m["many"] or m["weekday"] and not which)))
    return out


def coming(text: str, today: date) -> list[date]:
    """The days after today that the text writes as dates."""
    text, out = _undotted(text), set()
    for m in dates._DATE.finditer(text):
        word, year = m[2] or m[5], m[8] or m[9]
        month = dates._MONTHS.index(word.lower()[:3]) + 1 if word else int(m[6])
        for y in [2000 + int(year)] if year else [today.year, today.year + 1]:
            try:
                day = date(y, month, int(m[3] or m[4] or m[7]))
            except ValueError:
                continue
            if word != "may" and (year or day - today <= AHEAD - _GONE):
                out.add(day)
    for m in re.finditer(r"(?<![\w-])20\d\d-\d\d-\d\d(?![\w-])", text):
        try:
            out.add(date.fromisoformat(m[0]))
        except ValueError:
            pass
    for name, n in set(re.findall(rf"(?i)\b({dates._WEEKDAY}),? (?:the )?(\d{{1,2}})(?:st|nd|rd|th)\b", text.lower())):
        out |= {d for i in range(1, 63) if (d := today + timedelta(days=i)).day == int(n)
                and d.weekday() == _DAYS.index(name[:3])}
    return sorted(d for d in out if today < d <= today + AHEAD)


def ahead(text: str, sent: datetime, today: date) -> tuple[list[date], bool]:
    """The days still to come that the text gives, as dates or in words, where they can only be that day; and whether
    it gives any day that may be to come. A day that is today counts when it was sent before, or with a time to come."""
    first = sent.date()
    days = {d for d in coming(text, first - timedelta(days=1)) if d > first or later(text, sent)}
    days = sorted(d for d in days | {day for day, sure in spoken(text, sent) if sure} if d >= today)
    return days, bool(days) or maybe(text, sent, today)


def maybe(text: str, sent: datetime, today: date) -> bool:
    """Whether the text gives a day that may be to come, and code can't tell which: "next Friday"."""
    return any(day + _MAYBE >= today for day, sure in spoken(text, sent) if not sure)


def said(text: str, sent: datetime, day: date) -> bool:
    """Whether the only day the text says in words is this one. A weekday alone is the next one, unless it was sent on that
    weekday; which day "next Monday", "Mondays", "Monday week" or "in two days" is, code can't tell. Nor which day anything
    counts from in an email sent in the small hours: "tomorrow" at half past midnight is often the day it already is."""
    return sent.hour >= 4 and {d for d, _ in spoken(text, sent)} == {day} and (day - sent.date()).days < 7 and not re.search(
        r"(?i)\b(?:next|every|each|in \w+ days?|the \d+(?:st|nd|rd|th)?|(?:\w+day|Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)(?:s| week))\b", text)


def off(subject: str, text: str) -> bool:
    """Whether an email says something is off or moved."""
    return bool(_OFF.search(" ".join(f"{subject}\n{text}".split())))


def soon(subject: str, text: str, sent: datetime) -> bool:
    """Whether an email gives a day in words that no date writes, such as "next Friday", "tomorrow", "this weekend" or "on the
    12th" (0.29.23): it may change his plans though code can't place the day. The text is the email's own words, never the
    part under its closing; a day gone by ("last Friday", a "today" with no time to come) doesn't count."""
    words = _undotted(f"{subject}\n{text}")
    return bool(spoken(words, sent) or _SOON.search(words))


def undated(subject: str, text: str, sent: datetime) -> bool:
    """Whether an email that gives no day to come says something is off or moved, or is about today or a week. Today may
    be a date in a sentence; alone, it's the day of a newsletter."""
    words, first = f"{subject}\n{text}", sent.date()
    return bool(_OFF.search(words) or _VAGUE.search(words)) or any(
        first in coming(line, first - timedelta(days=1)) and _SAID.search(f"{line}.") for line in text.splitlines())


def about_school(sender: str, subject: str, text: str) -> bool:
    words = re.sub(r"[._@-]", " ", sender) + f"\n{subject}\n{text}"
    return bool(_SCHOOL.search(words) or "evaluat" in words.lower() and _CHILD.search(words))


def many(text: str) -> bool:
    """Whether an email was written to many: the first greeting in its first five lines names a group."""
    hi = next((x for x in [x for x in text.splitlines() if x.strip()][:5] if _GREETS.match(x)), "")
    return bool(_MANY.match(hi))


def names(text: str, children) -> bool:
    """Whether it has a child's name, also as the start of a longer one."""
    return any(re.search(rf"(?i)\b{re.escape(child)}", text) for child in children)


def private(text: str) -> bool:
    """Whether it has a private word."""
    return bool(_PRIVATE.search(text.replace("\u2019", "'")))


def marked(html: str) -> str:
    """An HTML email with a line where its signature or a quoted email starts, for `own` to cut at."""
    return _HTML_END.sub(lambda m: f"<br>{'-- ' if 'signature' in m[0].lower() else _QUOTED}<br>" + m[0], html)


def apart(msg) -> bool:
    """Whether anything in it is struck through, or another email is attached: neither shows in its words."""
    return any(p.get_content_type() == "message/rfc822" or
               p.get_content_maintype() == "text" and bool(_STRUCK.search(p.get_payload(decode=True) or b""))
               for p in msg.walk())


def bare(text: str) -> str:
    """Without its links and addresses."""
    return _ADDRESS.sub("(address)", _LINK.sub("(link)", text))


def _uncalled(lines: list[str]) -> tuple[list[str], str]:
    """The lines without each sentence that has a video call's link, number or passcode in it, also when it runs on to
    the next line, or that line has what a label names ("Passcode:"); and those sentences."""
    out, held, i, named = [], [], 0, False
    while i < len(lines):
        part, i = [lines[i]], i + 1
        while i < len(lines) and lines[i] and len(part[-1]) >= _FULL and part[-1][-1] not in ".!?":
            part, i = part + [lines[i]], i + 1
        said = re.split(r"(?<=[.!?])\s+", " ".join(part))
        took, left = [], []
        for n, x in enumerate(said):
            (took if _CALL.search(x) or named and not n else left).append(x)
        if part == [""] or not took:
            out += part
            continue
        named = bool(_CALL.search(said[-1]) and _LABEL.search(said[-1]))
        held += took
        if left:
            out.append(" ".join(left))
    return out, "\n".join(held)


def title(subject: str) -> str:
    """A subject as it may be sent."""
    return bare(" ".join(_uncalled([subject])[0]))


def _ends(lines: list[str], i: int) -> bool:
    """Whether an older email starts on this line."""
    line = lines[i]
    return bool(_END.match(line) or _END.match(f"{line} {lines[i + 1] if i + 1 < len(lines) else ''}".strip()) or (
        _HEADER.match(line) and sum(bool(_HEADER.match(x)) for x in lines[i:i + 6]) > 1))


def _plain(lines: list[str]) -> bool:
    """Whether what is under a signature is only that: no quote, no legal notice, and no line that gives a day or calls
    something off, also over two lines."""
    return not (any(x.startswith(">") or _FORWARDED.match(x.strip("- ")) or _DISCLAIMER.search(x) or _ends(lines, i)
                    for i, x in enumerate(lines))
                or any(p.search(x) for x in (*lines, " ".join(" ".join(lines).split()))
                       for p in (_DAY, _SPOKEN, _VAGUE, _OFF, dates._DATE)))


def own(text: str, subject: str = "") -> tuple[str, bool, str, list[str]]:
    """The email's own words, on their lines, up to "--" or a closing word; whether its dates have to ask, since words were
    taken out that no reader is sent, or it passes on someone else's; and what was taken out. Then, when nothing but the
    lines under its signature makes them ask, those lines (signatures.py)."""
    out, cut, under, quoted = [], [], [], False
    lines = [line.strip(" \t*\u00a0") for line in text.splitlines()]
    passed_on, skip = bool(_FORWARD.match(subject)), False
    for i, line in enumerate(lines):
        passed_on = passed_on or bool(_FORWARDED.match(line.strip("- ")))
        skip = bool(line) and (skip or bool(_DISCLAIMER.search(line)))      # to the end of its paragraph
        ends = _ends(lines, i)
        closes = line == "--" or _CLOSING.match(line)
        if closes or ends and not passed_on:
            cut.append(_THANKS.sub("", line) if closes else line)
            under, quoted = lines[i + 1:], not closes
            break
        gone = line.startswith(">") and not passed_on or skip or passed_on and (ends or _HEADER.match(line))
        (cut if gone else out).append(line)
    out = [x for n, x in enumerate(out) if x or n and out[n - 1]]
    out, call = _uncalled(out)
    call += "\n" + _uncalled([subject])[1]
    asks = (passed_on or any(re.search(r"\w", x) for x in cut if x != _QUOTED) or _says(call.splitlines())
            or any(len(re.findall(r"[^\W\d]{2,}", _unlinked(x))) > 3 for x in call.splitlines()))
    said = [x for x in under if x != _QUOTED and not _RULE.fullmatch(x)]                 # a lone symbol too
    more = asks or quoted or any(not _RULE.fullmatch(x) for x in cut[:-1])               # the last is the closing itself
    return (re.sub(r"\n{3,}", "\n\n", bare("\n".join(out))).strip(), asks or bool(said), bare("\n".join([*cut, *under, call])),
            said if not more and _plain(under) else [])


def _unlinked(text: str) -> str:
    return _ADDRESS.sub(" ", _LINK.sub(" ", text))


def _says(lines: list[str]) -> bool:
    text = _undotted(" ".join(lines))
    return bool(dates._DATE.search(text) or _SAID.search(text) or _OFF.search(text) or _SPOKEN.search(text))

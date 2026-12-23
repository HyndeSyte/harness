"""Dates from the kids' school or a teacher go from his mail straight onto Family, with no tap (0.29.4). A later mail
that moves or calls off one of them gets one card, and one tap does it (0.29.5).

His words, Dec 22: "Yes, no tap". DOCS.md (Dates from your mail) has the whole rule. The model reads whose it is; code
asks for a proven sender (proof) he trusts (_trusted), a day and time the email writes out (stated), nothing like it
already (_seen), and the caps. States: NEW (just read), fam_ask (on a card), fam_tap (a change he tapped, not handed
over yet), DONE's (being done, then done), fam_theirs (changed by someone), fam_done (over).

A change: `says` keeps the words that tell it, _meant finds the one event on Family they can only mean, and his tap hands
it to calendar_change.py, which writes over the version it reads, reads it back, and gives the receipt and its Undo.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from . import caldav, choices, ics_edit, imip, mail_dates, render
from .ledger import iso

log = logging.getLogger(__name__)

MAX_ITEMS, MAIL_CAP, DAY_CAP = 15, 10, 15      # read from an email, added from it, added in a day
FAR = timedelta(days=180)             # for a date with no year
SENDER = "mail_school_sender:"        # + an address: "1" let through, "ask" since an Undo
GROUP = "school:"                     # + a hash: one email from one sender
NEW = ("fam_new", "fam_moved", "fam_cancel")
DONE = {"fam_add": "fam_live", "fam_undo": "undone"}
_WORKING = f"state IN {tuple(DONE)}"
_ASK = (("Apply", "mail_dates_family"), ("Leave it", "mail_dates_skip"))
_PASSED_ON = re.compile(r"(?i)^\s*(re|fwd?|aw)\s*:")
_QUOTED = re.compile(r"(?i)\bon .{4,120}? wrote:|\b(original|forwarded) message\b|"
                     r"\bfrom: .{3,120}? (sent|date|to|subject): ")
_ODD_TITLE = re.compile(r"\d[\d\s().-]{5,}\d|@|www\.")
_WEAK = frozenset({"school", "class", "clas", "grade", "student", "kid"})
_MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
_MONTH = f"({'|'.join(_MONTHS)})" + r"(?:r?uary|ch|il|(?<=ju[nl])[ey]|ust|t(?:ember)?|(?:o|em)ber)?\b"
_WEEKDAY = r"(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\b"
_DATE = re.compile(rf"(?<![\w/:-])(?:({_WEEKDAY}),? (?:the )?)?(?:{_MONTH} ?(\d{{1,2}})(?:st|nd|rd|th)?|"
                   rf"(\d{{1,2}})(?:st|nd|rd|th)? (?:of )?{_MONTH}(?! \d{{1,2}}\b)|(\d{{1,2}})/(\d{{1,2}}))(?!\d|:\d)"
                   r"(?:,? ?/?20(\d\d)\b|/(\d\d)\b)?(?!/\d)", re.I)
_CLOCK = re.compile(r"(?i)(?<![\w:/.$#])(?:(noon|midnight)\b|(\d{1,2})(?::([0-5]\d))?\s*([ap])m\b|"
                    r"(\d{1,2}):([0-5]\d)(?![\d:]| *midnight))")
# Days no date writes: a number left over, a range or a count.
_NUMBER = re.compile(r"(?i)(?<![\w$.:#])\d{1,2}(?:(st|nd|rd|th)|(?!\w))|\b((?:four|fif|six|seven|eigh|nin|ten|eleven|"
                     r"twelf|\w+teen|\w+tie)th|(?:the|\w+ty)[- ](?:first|second|third)(?! ?\w))\b")
_GRADES = re.compile(r"(?i)\b(?:grades?|ages?|rooms?|bus|gate|door)\s#?[k\d]\d?(?:\s?[-\u2013&]\s?\d{1,2})?\b|"
                     r"\bk ?[-\u2013] ?\d\b|\b\d{1,2}(?:st|nd|rd|th)[- ]grade")
_PART = "(?:day|night|morning|afternoon|evening)"
_SPAN = re.compile(rf"(?i)\b(?:daily|nightly|ongoing|onwards?|and beyond|continu\w+|(?!holi|birth)\w*{_PART}s|"
                   rf"(?:two|three|four|five|six|seven|ten|several|multi|\d+)[- ]?day|"
                   rf"(?:every|each|any) (?:[\w-]+ ){{0,2}}(?:{_PART}|{_WEEKDAY})|{_PART} (?:before|after)|"
                   rf"(?:next|following|second|last|final) {_PART}|"
                   rf"(?:before|after|by|on|at) (?:\w+ )?(?:thanksgiving|christmas|holidays)|"
                   rf"(?:all|of the) (?:\w+ )?year|(?:through|thru|until|till)(?!\s*(?:\d|noon|midnight)))\b")
_WEEK = re.compile(r"(?i)\b(?:week(?!ly (?:news|update|note|e-?mail))|month|(?:season|semester|break|vacation)\b)")
_OPEN = re.compile(r"(?i)\b(?:from|since|as of|starting|beginning|after|before|around|about|not|now|(?:moved|changed|"
                   r"rescheduled|postponed|switched|pushed|shifted)\b.{0,40} (?:to|until|for))(?: on)?(?: the)? $")
# A change told of one name: only _PLAIN words may stand between the two, so a "concert rehearsal" isn't the concert.
_CHANGE = frozenset("move moved moving changed reschedule rescheduled rescheduling postpone postponed postponing switched "
                    "pushed shifted bumped cancel cancelled canceled cancelling canceling cancellation called now instead "
                    "won't can't cannot not longer hold".split())
_PLAIN = _CHANGE | frozenset(
    "@ is are was were be been being has have had will it its this that which we our originally previously scheduled planned "
    "set due weather illness snow because so but unfortunately sorry regret announce please note reminder update updated "
    "change changes correction news important notice day date time new until till back up out off put no take place held "
    "happen happening at in need decided annual again plans monday tuesday wednesday thursday friday saturday sunday".split())
_MAYBE = re.compile(r"(?i)\b(?:not|\w+n't|still|if|unless|may|might|could|would|should|in case|maybe|possibl[ey]|"
                    r"tentative\w*|considering|likely|back on|by mistake|in error|rain date)\b")
_NO_LONGER = re.compile(r"(?i)\b(?:(?:will|can) ?not|won't|can't)\b(?! be (?:cancel|mov|resch|postp|chang))")
_GOES_ON = re.compile(r"(?i)(?:it|this|that|we|(?:the |its |our )?new (?:date|day|time)|instead)\b")
_NEARBY = re.compile(r"(?i)\b(?:today|tonight|tomorrow|week|month)\b")
_PUT_OFF = re.compile(r"(?i)\b(?:postpon\w+|put off|on hold)\b")
_HOW = {True: (("Move it", "mail_dates_family"), ("Leave it", "mail_dates_skip")),
        False: (("Take it off", "mail_dates_family"), ("Leave it", "mail_dates_skip"))}
# Mail many share: list only an exact address there.
_SHARED = frozenset((
    "gmail googlemail google googlegroups groups icloud me mac aol ymail mail proton protonmail pm fastmail "
    "hey zoho tutanota yandex gmx yahoo hotmail outlook live msn comcast xfinity verizon att sbcglobal bellsouth "
    "cox spectrum rr optonline earthlink onmicrosoft microsoft parentsquare classdojo remind schoology "
    "instructure powerschool schoolmessenger infinitecampus blackboard blackbaud myschoolapp finalsite edlio apptegy "
    "thrillshare smore seesaw bloomz talkingpts peachjar signupgenius jotform eventbrite "
    "evite teamsnap mailchimp mailchimpapp mcsv mcdlv rsgsv constantcontact ccsend sendgrid amazonses mailgun "
    "sparkpostmail hubspot substack brevo mailerlite createsend salesforce zendesk "
    "freshdesk helpscout wix squarespace weebly wordpress").split())
_HEAD = {"added": "From school mail, now on Family",
         "there": "Already on your calendars",
         "theirs": "Left as it is on Family, since someone changed it",
         "unsure": "Not confirmed on Family, so don't count on it"}


def proof(raw: bytes) -> str:
    """The address Gmail proves this email is from, when it is that sender's own new message; else ""."""
    try:
        (addr, _, proven), msg = imip.sender(raw), imip._read(raw)
        passed_on = any(msg.get(h) for h in ("In-Reply-To", "References", "Resent-From", "List-Post"))
        return addr if proven is True and not passed_on else ""
    except Exception:                          # noqa: BLE001
        return ""


def _times(text: str) -> set[str]:
    """The times, as HH:MM; a bare one by its range's end ("4:00 to 7:00 PM"), or from 12:00 to 3:59, else "?"."""
    out = set()
    for c in _CLOCK.finditer(text):
        h, m = int(c[2] or c[5] or 12), int(c[3] or c[6] or 0)
        end = re.match(r"(?i)\s*(?:[-\u2013\u2014]|to|until) ?(\d+)(?::\d\d)? ?([ap])m\b", text[c.end():])
        half = c[4] or end and h % 12 < int(end[1]) % 12 and end[2]
        pm = c[1].lower() == "noon" if c[1] else half not in ("a", "A")
        sure = 0 < h < 13 if c[1] or half else h in (12, 1, 2, 3) and not (end and end[2] in "aA")
        out.add(f"{h % 12 + 12 * pm:02d}:{m:02d}" if sure else "?")
    return out


def _is(m, day: date) -> bool:
    """Whether a date as written is this day, its weekday aside."""
    word, year = m[2] or m[5], m[8] or m[9]
    month = _MONTHS.index(word.lower()[:3]) + 1 if word else int(m[6])
    return word != "may" and (month, int(m[3] or m[4] or m[7])) == (day.month, day.day) and (not year or year == f"{day:%y}")


def _undotted(text: str) -> str:
    """Without the dots that end no sentence: "6 p.m. on Dec. 10"."""
    text = re.sub(rf"(?i)\b([ap])\.\s?m\b(?:(\.)(?=\s+(?!{_MONTH}|{_WEEKDAY})(?-i:[A-Z]))|\.)?", r"\1m\2", text)
    return re.sub(rf"(?i)\b({_MONTH}|{_WEEKDAY})\.", r"\1", text)


def written(text: str, day: str) -> str:
    """This day, when the email writes it as a date; else ""."""
    try:
        return day if any(_is(m, date.fromisoformat(day)) for m in _DATE.finditer(_undotted(text))) else ""
    except ValueError:
        return ""


def _sentences(text: str) -> list[str]:
    """Each sentence, with a stop, or list line, without."""
    lines = [" ".join(line.split()) for line in _undotted(text).splitlines()]
    return [p for s in lines for p in re.split("(?<=[.!?]) ", s + "." * bool(re.search("[.!?] ", s)))]


def _accounted(part: str, day: date, what: str, others) -> bool:
    """Whether each day here is `day`, or one of the `others` read from the email, named without this one. A
    weekday, month or number left over, or a range or count, is nobody's."""
    names, days = mail_dates._names, []
    mine, words = names(what), names(part)
    hits = list(_DATE.finditer(part))
    for m in hits:
        if _is(m, day):
            days.append(day)
            continue
        its = [x["date"] for x in others if isinstance(x, dict) and written(m[0], str(x.get("date"))) and (
            names(str(x.get("what"))) - mine) & words]
        if not its or mine <= words or re.search(r"(?i)\b(it|they)\b", part):
            return False
        days.append(date.fromisoformat(its[0]))
    rest = _GRADES.sub(" ", _CLOCK.sub(" ", _DATE.sub(" ", part)))
    said = {w.lower()[:3] for w in re.findall(rf"(?i)\b{_WEEKDAY}", part) + re.findall(rf"(?i)\b{_MONTH}", rest)}
    return said <= {"may", *(f"{d:{f}}".lower() for d in days for f in ("%a", "%b"))} and not (
        _SPAN.search(part) or _WEEK.search(part) or any(hits or n[1] or n[2] for n in _NUMBER.finditer(rest)))


def stated(text: str, day: date, at: str, today: date, what: str = "", others=()) -> bool:
    """Whether the email writes this day (with no year it's near) and time only on a line of a list of three or more, with
    no other day, and every day up to the lines next to it, and where it's named, is accounted for."""
    parts, found = _sentences(text), False
    dated = [i for i, p in enumerate(parts) if _DATE.search(p)]
    rows = [i for i in dated if parts[i][-1] not in ".!?"]
    for i in dated:
        part = parts[i]
        own = [m for m in _DATE.finditer(part) if _is(m, day)]
        if not own:
            continue
        if i not in rows or len(rows) < 3 or not _accounted(f"{what}: {part}", day, what, ()):
            return False
        a, b = max((j for j in dated if j < i), default=0), min((j for j in dated if j > i), default=len(parts))
        names = mail_dates._names
        if any(_OPEN.search(part[:m.start()]) for m in own) or not all(
                _accounted(p, day, what, others) for j, p in enumerate(parts) if a <= j <= b or names(what) <= names(p)):
            return False
        times = _times(part)
        found = found or "?" not in times and (not at or at in times) and (
            day - today <= FAR or any(m[8] or m[9] for m in own))
    return found


def listed(option, sender: str) -> tuple[bool, int]:
    """Whether school_senders names this address, or exactly its domain; and how many entries can't count."""
    entries = [e.removeprefix("@") for e in re.split(r"[\s,;]+", str(option or "").lower()) if e]
    fit = [e for e in entries if imip._ADDRESS.fullmatch(e) or (
        imip._DOMAIN.fullmatch(e) and _SHARED.isdisjoint(e.split(".")[:-1]))]
    return bool(sender) and (sender in fit or sender.rpartition("@")[2] in fit), len(entries) - len(fit)


def _own(m) -> bool:
    """The proven sender's own new message."""
    return bool(m.proven and m.proven == mail_dates.sender_of(m.sender) and not _PASSED_ON.match(m.subject)
                and not _QUOTED.search(m.text))


def shown(m, what: str, day: date, at: str, today: date, others) -> bool:
    """Everything the email itself must show."""
    return bool(_own(m) and not _ODD_TITLE.search(what) and stated(f"{m.subject}\n{m.lines}", day, at, today, what, others))


def _stems(text: str) -> list[tuple[str, str, int, int]]:
    return [(mail_dates._stem(w[0]), w[0], *w.span()) for w in re.finditer(r"@|[^\W_]+(?:'\w+)?", text.casefold())
            if w[0] not in mail_dates._STOP]


def _on(m, day: date) -> bool:
    """A date as written is this day, its weekday too."""
    return _is(m, day) and (not m[1] or m[1].lower()[:3] == f"{day:%a}".lower())


def says(text: str, what: str) -> list[str]:
    """The sentences and list lines that say this very thing is moved or called off. None when one of them may be about
    something else ("the concert rehearsal"), says only maybe, or gives more days than dates."""
    text = re.sub(r"['\u2019]s\b", "", text).replace("\u2019", "'")
    want = [s for s, *_ in _stems(re.sub(r"['\u2019]s\b", "", what))]
    parts, out, last = _sentences(text), [], -2
    for i, part in enumerate(parts):
        t = re.sub(r"\b\d{1,2} ?[-\u2013] ?@", "@", _CLOCK.sub(" @ ", _DATE.sub(" @ ", part)).casefold())
        words = _stems(t)
        at = [k for k in range(len(words) - len(want) + 1) if want and sorted(
            w[0] for w in words[k:k + len(want)]) == sorted(want)]
        change = any(w[1] in _CHANGE for w in words)
        if not at and not (last == i - 1 and _GOES_ON.match(part) and ("@" in t or change)):
            continue
        rest = _GRADES.sub(" ", t)
        if _MAYBE.search(_NO_LONGER.sub("", t)):
            return []
        if not change and at:
            continue
        if _SPAN.search(re.sub(r"\b(?:un)?till?\b", "to", t)) or any(n[1] or n[2] or n[0] for n in _NUMBER.finditer(rest)):
            return []
        for k in at:
            end, tied = k + len(want), False
            ok = lambda j: 0 <= j < len(words) and words[j][1] in _PLAIN              # noqa: E731
            gap = lambda j: t[words[j][3]:words[j + 1][2]] if 0 <= j < len(words) - 1 else "."       # noqa: E731
            j = end
            while ok(j) and not re.search("[;.!?]", gap(j - 1)) and not tied:
                tied, j = words[j][1] in _CHANGE, j + 1
            j = k - 1
            while ok(j) and not re.search("[,;|.!?]", gap(j)) and not tied:
                tied, j = words[j][1] in _CHANGE, j - 1
            if not tied or not (ok(k - 1) or re.search("[,;|.!?]", gap(k - 1))) or not (
                    ok(end) or re.search("[;|.!?]", gap(end - 1))):
                return []
        out, last = [*out, part], i
    return out if len("".join(out)) <= 600 else []


def change(m, what: str, day: date, it: dict, today: date) -> str:
    """What the email itself says of a move or a cancellation, kept with its row."""
    was, off, sure = str(it.get("was") or ""), it.get("cancelled") is True, it.get("sure") is True
    told = says(f"{m.subject}\n{m.lines}", what) if it.get("school") is True and _own(m) else []
    if not off and not (sure and any(_on(d, day) for p in told for d in _DATE.finditer(p))):
        told = []                              # a new day the email doesn't write
    return json.dumps({"was": written(m.text, was) if was != str(day) else "", "old": str(day) if off else was,
                       "sure": sure, "says": told, "moved": not off, "school": it.get("school") is True,
                       "day": not (off and not sure and day == today and not written(m.text, str(day)))})


def _same_school(a: str, b: str) -> bool:
    """One address, or two at one domain that isn't shared."""
    da, db = a.rpartition("@")[2], b.rpartition("@")[2]
    return bool(a) and (a == b or da == db and _SHARED.isdisjoint(da.split(".")[:-1]))


def _batch(row: dict) -> str:
    """One email from one sender."""
    return GROUP + hashlib.sha256(f"{row['message_id']}|{row['sender']}".encode()).hexdigest()[:16]


def _day(d: str) -> str:
    return f"{date.fromisoformat(d):%a %b} {int(d[8:])}"


def _title(row: dict) -> str:
    return f"{mail_dates.PREFIX[row['kind']]}: {row['what']}"


class SchoolDates:
    def __init__(self, md):
        self.md, self.ledger = md, md.ledger      # mail_dates.MailDates
        self.tried: dict[str, datetime] = {}      # each row's last try

    def _option(self, name: str):
        try:
            with open(os.path.join(self.md.data_dir, "options.json"), encoding="utf-8") as f:
                return json.load(f).get(name)
        except (OSError, ValueError, AttributeError):
            return None

    def option_on(self) -> bool:
        """On unless he turned it off."""
        return self._option("school_dates") is not False

    def reads(self, header: str) -> bool:
        """A listed school's mail is read whatever its subject says (in the mail worker: no ledger)."""
        return self.option_on() and listed(self._option("school_senders"), mail_dates.sender_of(header))[0]

    def _trusted(self, sender: str) -> bool:
        """Let through on its school card, or listed; not since an Undo."""
        ok, unused = listed(self._option("school_senders"), sender)
        if unused:  # never which
            log.warning("school_senders: %d not used (list a school's own domain, or an exact address)", unused)
        mark = self.ledger.get_meta(SENDER + sender)
        return mark == "1" or (mark is None and ok)

    def _rows(self, where: str, *args) -> list[dict]:
        return [dict(r) for r in self.ledger.db.execute(f"SELECT * FROM mail_dates WHERE {where} ORDER BY day, rowid",
                                                        args)]

    def _set(self, key: str, db=None, **cols) -> None:
        if db is None:
            with self.ledger.tx() as db:
                return self._set(key, db, **cols)
        db.execute(f"UPDATE mail_dates SET {', '.join(c + '=?' for c in cols)} WHERE key=?", (*cols.values(), key))

    def keep(self, key: str, f, db) -> None:
        """A date just read that may go on, or a change to one (_changed). `shown` keeps what the email says of it."""
        if self.option_on() and self.md.family_on():
            db.execute("UPDATE mail_dates SET state=?, shown=? WHERE key=? AND state='found'",
                       ("fam_cancel" if f.cancelled else "fam_moved" if f.moved else "fam_new", f.was, key))
        elif f.cancelled:
            self._set(key, db, state="skipped")

    def run(self, *, on: bool) -> None:
        """Not `on` (stopped, or mail dates off): only his Undo."""
        on = on and self.md.family_on() and self.md.chat_id is not None
        self.local = self.ledger.now().astimezone(ZoneInfo(self.md.tz))
        self.today = self.local.date().isoformat()
        if on:
            self._plan()
            self._tapped()
        for row in self._rows(_WORKING):
            if on or row["state"] == "fam_undo":
                self._work(row)
        self._tell()

    def _names(self, text: str) -> frozenset[str]:
        """The words that say which thing, and any number (Grade 2 isn't Grade 3)."""
        return (mail_dates._slot_names(text, self.md._name_option()) - _WEAK) | set(re.findall(r"\d+", text))

    def _plan(self) -> None:
        self._changed()
        now, rows, close, mail = self.ledger.now(), [], [], None
        for row in self._rows(f"state IN {NEW}"):
            if row["day"] < self.today:
                self._set(row["key"], state="skipped")
            elif row["state"] != "fam_new":
                continue
            elif mail and _batch(row) != mail:
                continue  # next tick
            elif (seen := self._seen(row)) in ("clear", "close"):
                (rows if seen == "clear" else close).append(row)
                mail = _batch(row)
            elif seen == "there":
                self._set(row["key"], state="known")
            elif seen or now - datetime.fromisoformat(row["created_at"]) >= mail_dates.CHECK_WAIT:
                self._set(row["key"], state="found")
        if not mail:
            return
        midnight = iso(self.local.replace(hour=0, minute=0, second=0, microsecond=0))
        today = len(self._rows("batch LIKE ? AND wrote_at>=?", GROUP + "%", midnight))
        sender = (rows + close)[0]["sender"]  # one for all of them: _batch
        trusted = self._trusted(sender)
        go = trusted and len(rows) <= MAIL_CAP and today + len(rows) <= DAY_CAP
        told = "" if trusted else "trust"              # what Apply on this card may do: until an Undo
        if go:
            ask, batch = close, mail + "n"
            why = "One by that name is there at another time. Apply puts this on Family too"
        else:
            ask, batch = sorted(rows + close, key=lambda r: r["day"]), mail
            why = "That's more than I add without asking. Apply puts it on Family" if trusted else (
                "You undid one" if self.ledger.get_meta(SENDER + sender) else "I haven't added any") + (
                " from this address. Apply puts it on Family, and later school dates from this exact address go "
                "straight on, with a line to you each time")
        with self.ledger.tx() as db:
            for row in rows if go else []:
                self._set(row["key"], db, state="fam_add", batch=mail, told_batch=mail, told="school_added",
                          wrote_at=iso(now))
            for row in ask:
                self._set(row["key"], db, state="fam_ask", batch=batch, told_batch=batch, told=told, wrote_at="")
            if ask:
                self.md._post_card({"key": batch}, "<b>From school mail, for the Family calendar?</b>\n"
                                   + "\n".join(map(self._line, ask)) + f"\nSent from: {render.escape(sender)}\n{why}."
                                   " Leave it puts it on no calendar.", _ASK, db)

    def _there(self, row: dict) -> tuple[str | None, list]:
        """On his calendars: "there"; "close" (that name, another time or number); "" or None (unread). And the day."""
        on = self.md._on_calendars(row)
        day = self.md._on_day(self.md.address(), date.fromisoformat(row["day"])) if on is not None else None
        if day is None:
            return None, []
        if not on:
            return "" if on is False else "unclear", day
        mine, slot = self._names(row["what"]), self._slot(row)
        return "there" if any(self._names(t) == mine and (not slot or s == slot) for t, s in day) else "close", day

    def _slot(self, row: dict) -> datetime | None:
        at = mail_dates._at(row)
        return datetime.fromisoformat(f"{row['day']}T{at}").replace(tzinfo=ZoneInfo(self.md.tz)) if at else None

    def _seen(self, row: dict) -> str | None:
        """"there" (or dealt with before), "close", "unclear" (something might be it), "clear" or None."""
        out, day = self._there(row)
        mine, slot = self._names(row["what"]), self._slot(row)
        if out != "" or not mine:
            return "unclear" if out == "" else out
        out = "clear"
        # And what his mail gave before, even if undone or left off.
        for title, start, state in [(t, s, "") for t, s in day] + [
                (r["what"], self._slot(r), r["state"]) for r in self._rows(
                    f"day=? AND key<>? AND state NOT IN {NEW}", row["day"], row["key"])]:
            names = self._names(title)
            if names == mine and state != "fam_done":
                if not (slot and start) or (state and start == slot):
                    return "there"
                out = "close"
            elif out == "clear" and (names & mine or (slot and start and abs(start - slot) <= mail_dates.NEAR)):
                out = "unclear"
        return out

    def _changed(self) -> None:
        """A later mail's moves and cancellations. One that can only mean one event this code put on gets its card
        (_card). The rest change nothing: one message for each kind says what they are, and Apply puts a move's new
        day on."""
        rows = self._rows("state IN ('fam_moved','fam_cancel') AND day>=?", self.today)
        rows = self._cards([{**r, "shown": json.loads(r["shown"] or "{}")} for r in rows])
        for mail, state in {(_batch(r), r["state"]): 1 for r in rows}:
            mine = [r for r in rows if (_batch(r), r["state"]) == (mail, state)]
            if self._quiet(mine):
                continue
            moved, lines = state == "fam_moved", []
            with self.ledger.tx() as db:
                for r in mine:
                    was = r["shown"].get("was")
                    line = self._line(r) if r["shown"].get("day", True) else render.escape(_title(r))
                    lines.append(line + (f" (it was {_day(was)})" if was else ""))
                    self._set(r["key"], db, state="fam_ask" if moved else "fam_done", batch=mail + "m",
                              told_batch=mail + "m", told="", shown="")
                did = "moves this" if moved else "calls this off"
                who = "A school mail" if any(r["shown"].get("school", True) for r in mine) else "An email"
                text = (f"<b>{who} {did}. I haven't changed Family:</b>\n"
                        + "\n".join(lines) + f"\nThe email says it's from: {render.escape(mine[0]['sender'])}\n")
                if moved:
                    self.md._post_card({"key": mail + "m"}, text + "Apply puts the new day on Family. If the old one "
                                       "is there, it stays until you take it off.", _ASK, db)
                else:
                    self._say(text + "If it's on Family, it's still there.", db)

    def _family(self) -> list | None:
        """[(day, HH:MM or "", item)] on Family from today, a year on; None when it can't be read."""
        zone, out = ZoneInfo(self.md.tz), []
        start = self.local.replace(hour=0, minute=0, second=0, microsecond=0)
        try:
            read = self.md.family.items_between(start, start + mail_dates.AHEAD + timedelta(days=1), self.md.tz)
        except Exception as e:                 # noqa: BLE001
            log.warning("school dates: Family read failed: %s", type(e).__name__)
            read = None
        for item in read.items if read is not None else []:
            when = item.occ.start
            timed = isinstance(when, datetime) and not item.occ.all_day
            when = when.astimezone(zone) if timed else when
            out.append((when.date() if isinstance(when, datetime) else when, f"{when:%H:%M}" if timed else "", item))
        return out if read is not None else None

    def _meant(self, row: dict, family: list) -> dict | None:
        """The one event this change can only mean, put on by this code from the same school's mail. None when no event or
        more than one could be meant. `there`: one by that name is on the new day already."""
        e = row["shown"]
        if not e.get("says"):
            return None
        text, new, moved = "\n".join(e["says"]), date.fromisoformat(row["day"]), e["moved"]
        mine, words, dates = self._names(row["what"]), self._names(text), list(_DATE.finditer(text))
        short = lambda d: f"{d:%a}".lower()                                                  # noqa: E731
        loose = {w.lower()[:3] for w in re.findall(rf"(?i)\b{_WEEKDAY}", _DATE.sub(" ", text))} - (
            {short(new)} if moved else set())
        near = bool(loose or _NEARBY.search(text))         # "tomorrow", "Thursday": the model says which day
        try:
            old = date.fromisoformat(e["old"])
        except ValueError:
            old = None

        def fits(day: date) -> bool:
            return (all(_on(m, day) or moved and _on(m, new) for m in dates) and loose <= {short(day)}
                    and (old == day or not near and (not old or not moved and not e["sure"])))
        could, there = [], False
        for day, at, item in family:
            names = self._names(item.occ.summary)
            if moved and day == new and names == mine and (not row["at"] or at == row["at"]):
                there = True
            elif names & mine and (names <= mine or mine <= names or names <= words) and fits(day):
                could.append((day, at, item))
        known = [c for c in could if near or any(_on(m, c[0]) for m in dates)]
        times = _times(re.sub(r"(?i) ?[-\u2013] ?\d{1,2}(?::\d\d)? ?([ap]m)", r" \1", text)) - {"?", row["at"] if moved else "?"}
        if len(known or could) != 1:
            return {"there": there and not could and not _PUT_OFF.search(text), "item": None}
        [(day, at, item)] = known or could
        if self._names(item.occ.summary) != mine or (times and at and at not in times):
            return None
        uids, mine_of = caldav._uids(item.data), []
        for r in self._rows("state IN ('fam_live','family')"):
            if _same_school(r["sender"], row["sender"]) and ("hm-" + r["key"] in uids or (
                    r["state"] == "family" and (r["day"], _title(r)) == (day.isoformat(), item.occ.summary))):
                mine_of.append(r)
        if not mine_of:
            return None
        as_put = any(len(uids) == 1 and caldav._as_sent(item.data, self._ics(r, next(iter(uids)))) for r in mine_of)
        return {"day": day, "at": at, "item": item, "row": mine_of[-1], "there": there, "edited": not as_put}

    def _cards(self, rows: list[dict]) -> list[dict]:
        """One card for each change that can only mean one event, and one tap does it. The rest, to be said."""
        family = self._family() if any(r["shown"].get("says") for r in rows) else []
        left, done, now = [], set(), self.ledger.now()
        for row in sorted(rows, key=lambda r: r["state"] != "fam_moved"):
            if family is None and now - datetime.fromisoformat(row["created_at"]) < mail_dates.CHECK_WAIT:
                continue                       # next tick
            got = self._meant(row, family or [])
            item, new = got and got["item"], f"{row['day']}{row['at'] or ''}" * row["shown"].get("moved", False)
            sign = GROUP + "=" + hashlib.sha256(f"{sorted(self._names(row['what']))}|{new}|{item and got['day']}".encode()
                                                ).hexdigest()[:16]
            if got is None or not item and not got["there"]:
                left.append(row)
            elif not item or (_batch(row), item.href) in done or self._rows(
                    "told_batch=? AND created_at>?", sign, iso(now - timedelta(seconds=mail_dates.ASK_TTL_S))):
                self._set(row["key"], state="known")      # so already, or asked already
            elif not self._quiet([row, {"day": got["day"].isoformat()}]):
                done.add((_batch(row), item.href))
                self._card(row, got, sign)
        return left

    def _card(self, row: dict, got: dict, sign: str) -> None:
        e, item = row["shown"], got["item"]
        title, moved = render.escape(item.occ.summary), e["moved"]
        now = f"{_day(got['day'].isoformat())}{mail_dates._clock(got['at'])}: {title}"
        quote = " ".join(e["says"])
        if not moved:
            did = "puts this off, with no new day" if _PUT_OFF.search(quote) else "calls this off"
            lines = [f"<b>A school mail {did}. Take it off Family?</b>", now]
        else:
            at = row["at"] or got["at"]
            lines = ["<b>A school mail moves this. Move it on Family?</b>", f"Now: {now}",
                     f"New: {_day(row['day'])}{mail_dates._clock(at)}: {title}"]
            if got["there"]:
                lines.append("The new day is on Family already, so Move it takes the old one off.")
            elif at and not row["at"]:
                lines.append("The email gives no new time, so it keeps its time.")
        if got["edited"]:
            lines.append("Someone changed this event on Family since I put it on. " + (
                "Their changes stay with it." if moved and not got["there"] else "Their changes go with it; Undo brings them back."))
        if not render.has_link(quote):
            lines.append(f"The email says: \u201c{render.escape(quote[:300])}\u201d")
        with self.ledger.tx() as db:
            self._set(row["key"], db, state="fam_ask", told="", batch="", told_batch=sign,
                      shown=json.dumps({**e, "card": [item.href, item.etag, item.occ.summary]}))
            self.md._post_card({"key": f"{GROUP}={row['key']}"}, "\n".join(lines) + "\nSent from: "
                               + render.escape(row["sender"]) + "\nLeave it changes nothing.", _HOW[moved], db)

    def _tapped(self) -> None:
        """A change he tapped: Family is read again, and only the event on his card, unchanged since, is handed over."""
        rows = [{**r, "shown": json.loads(r["shown"])} for r in self._rows("state='fam_tap'")]
        family = self._family() if rows else None
        for row in rows:
            late = self.ledger.now() - datetime.fromisoformat(row["wrote_at"]) >= mail_dates.CHECK_WAIT
            if family is None and not late:
                continue
            got, e = self._meant(row, family or []), row["shown"]
            item, sent = got and got["item"], False
            if item and [item.href, item.etag, item.occ.summary] == e["card"]:
                sent = self.md.change_family is not None and self.md.change_family(self._asks(row, got), (
                    f"From his mail, on the Family calendar: {item.occ.summary}"))
            moving = sent and e["moved"] and not got["there"]
            with self.ledger.tx() as db:
                self._set(row["key"], db, **({"state": "family", "what": got["row"]["what"], "kind": got["row"]["kind"],
                                              "at": row["at"] or got["at"]} if moving else {"state": "fam_done"}))
                if not sent:
                    why = "I couldn't read Family" if family is None else "It changed on Family since the card"
                    self._say(f"{why}, so I left it alone: {render.escape(e['card'][2])}.", db)

    def _asks(self, row: dict, got: dict) -> dict:
        """The change as calendar_change.py takes it."""
        occ, new, zone = got["item"].occ, date.fromisoformat(row["day"]), ZoneInfo(self.md.tz)
        long, first, last = occ.end - occ.start, "", ""
        remove = got["there"] or not row["shown"]["moved"]
        days = [got["day"] + timedelta(days=n) for n in range(max(1, long.days) if remove and not got["at"] else 1)]
        if not remove and (at := row["at"] or got["at"]):
            start = datetime.fromisoformat(f"{new}T{at}").replace(tzinfo=zone)
            first, last = start.isoformat(), (start + (long if got["at"] else timedelta(hours=1))).isoformat()
        elif not remove:
            first, last = str(new), str(new + timedelta(days=max(1, long.days) - 1))
        return {"calendar": "family", "op": "remove" if remove else "move", "title": occ.summary,
                "dates": ",".join(map(str, days)), "start": first, "end": last, "days": "", "until": "", "location": "",
                "kind": "", "every": ""}

    def _ics(self, row: dict, uid: str) -> str:
        day = date.fromisoformat(row["day"])
        start = self.md._start_at(row, day)
        end = start + timedelta(hours=1) if start else day + timedelta(days=1)
        return ics_edit.build(uid, _title(row), start or day, end, "", "", self.md.tz, self.ledger.now())

    def _work(self, row: dict) -> None:
        key, state, now = row["key"], row["state"], self.ledger.now()
        if now - self.tried.get(key, now - timedelta(days=1)) < timedelta(minutes=1):
            return
        if state == "fam_add" and row["day"] < self.today:
            self._set(key, state="fam_done", told="")
            return
        self.tried[key] = now
        got = self._step(row)
        if got == "unsure" and now - datetime.fromisoformat(row["wrote_at"]) < mail_dates.RETRY_FOR:
            return
        after = {"done": DONE[state], "there": "known"}.get(got, "fam_live" if state == "fam_add" else "fam_theirs")
        self._set(key, state=after, told=row["told"] if got == "done" else "school_" + got if got in _HEAD else "")

    def _step(self, row: dict) -> str:
        """Put on or taken off, read before and after: "done", "there" (already), "theirs" (edited) or "unsure"."""
        # One address each, so a lost answer makes no second event.
        uid = "hm-" + row["key"]
        ics = self._ics(row, uid)
        client, add = self.md.family, row["state"] == "fam_add"
        href = client.href_for(uid)
        for tried in (False, True):
            out, body = client.fetch(href)
            if out.kind == "ok" and add:
                return "done" if uid in caldav._uids(body) else "unsure"
            if out.kind == "gone" and not add:
                return "done"
            if out.kind not in ("ok", "gone") or tried:
                return "unsure"
            if add:
                seen, _ = self._there(row)             # "close" was his to say
                if seen in ("there", None):
                    return seen or "unsure"
                client.put_new(href, ics)
            elif not caldav._as_sent(body, ics):
                return "theirs"
            elif out.etag:
                client.remove_at(href, out.etag)
        return "unsure"

    def _say(self, text: str, db, **kw) -> None:
        self.ledger.enqueue(chat_id=self.md.chat_id, kind="reply", text=render.fit(text), db=db, **kw)

    def _line(self, row: dict) -> str:
        at = row["at"] if row["kind"] in mail_dates.TIMED else ""
        return f"{_day(row['day'])}{mail_dates._clock(at)}: {render.escape(_title(row))}"

    def _quiet(self, rows: list[dict]) -> bool:
        """Whether it's night and none of these is for the next day."""
        late = self.local.hour >= 22
        return (late or self.local.hour < 7) and min(r["day"] for r in rows) > (
            self.local + timedelta(days=late)).date().isoformat()

    def _tell(self) -> None:
        """One message for each email, once it's settled."""
        for batch in {r["told_batch"]: 1 for r in self._rows("told LIKE 'school_%' AND state<>'fam_ask'")}:
            rows = self._rows("told_batch=?", batch)
            if any(r["state"] in DONE for r in rows) or self._quiet(rows):
                continue
            parts = []
            for told, head in _HEAD.items():
                lines = [self._line(r) for r in rows if r["told"] == "school_" + told]
                if lines:
                    parts.append(f"<b>{head}:</b>" + ("\n" if len(lines) > 1 else " ") + "\n".join(lines))
            undo, kw = sum(r["state"] == "fam_live" for r in rows), {}
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_dates SET told='' WHERE told_batch=?", (batch,))
                if undo:
                    nonce = choices.mint(self.ledger, kind="mail_dates_undo", target=batch, chat_id=self.md.chat_id,
                                         ttl_s=mail_dates.UNDO_TTL_S, db=db)
                    kw = {"binds": [{"type": "choice", "nonce": nonce}], "buttons": [[
                        ("Undo these" if undo > 1 else "Undo", choices.callback_data(nonce))]]}
                self._say("\n".join(parts), db, **kw)

    def on_choice(self, kind: str, batch: str) -> str:
        """Undo, Apply or Leave it."""
        now = iso(self.ledger.now())
        with self.ledger.tx() as db:
            if kind == "mail_dates_undo":
                gone = self._rows("state='fam_live' AND batch=?", batch)
                for row in gone:
                    self._set(row["key"], db, state="fam_undo", told="", wrote_at=now)
                self.tried.clear()
                if not gone:
                    return "That's already undone."
                sender = gone[0]["sender"]
                self.ledger.set_meta(SENDER + sender, "ask", db)
                db.execute("UPDATE mail_dates SET told='' WHERE state='fam_ask' AND sender=?", (sender,))
                return f"Undoing that on Family now. School dates from {render.escape(sender)} ask you first again."
            apply = kind == "mail_dates_family"
            if batch.startswith(GROUP + "="):      # a move or cancellation (_card)
                row = self._rows("key=? AND state='fam_ask'", batch[len(GROUP) + 1:])
                if not row:
                    return "That one's already settled."
                self._set(row[0]["key"], db, state="fam_tap" if apply else "skipped", wrote_at=now)
                return "Changing that on Family now." if apply else "Left Family as it is."
            asked = self._rows("told_batch=? AND state='fam_ask'", batch)
            if not asked:
                return "That one's already settled."
            for row in asked:
                self._set(row["key"], db, **({"state": "fam_add", "told": "school_added", "wrote_at": now} if apply else
                                             {"state": "skipped"}))
            if apply and all(r["told"] == "trust" for r in asked):
                self.ledger.set_meta(SENDER + asked[0]["sender"], "1", db)
        return "Putting that on Family now." if apply else mail_dates.LEFT_OFF

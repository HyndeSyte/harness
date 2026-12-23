"""Dates from the kids' school or a teacher go from his mail straight onto Family, with no tap (0.29.4). A later mail that
moves or calls off one gets one card, and one tap does it (0.29.5): `says` keeps the words that tell it, _meant finds the
one event they can only mean, and calendar_change.py makes the change, with its receipt and Undo.

His words, Dec 22: "Yes, no tap". DOCS.md (Dates from your mail) has the whole rule. The model reads whose it is; code
asks for a proven sender (proof) he trusts (_trusted), a day and time the email writes out (stated), nothing like it
already (_seen), and the caps. States: NEW (just read), fam_ask (on a card), fam_tap (a change he tapped), DONE's (being
done, then done), fam_theirs (changed by someone), fam_done (over).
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
# A change told of one name: only plain words may stand between the two, so "concert rehearsal" isn't the concert.
_CHANGE = (r"(?:moved?|moving|changed|rescheduled?|postponed?|switched|pushed|shifted|bumped|cancell?(?:ed|ing|ation)?|"
           r"called off|now|instead|won't|can't|cannot|not|no longer|on hold|put off)\b")
_LINK = r"(?:the|a|our|this|to|for|of|on|by|from|at|in)\b"
_PLAIN = (r"(?:qq|is|are|was|were|will|be|been|has|have|had|must|we|it|its|originally|previously|scheduled|planned|set|due|"
          r"snow|weather|illness|unfortunately|sorry|please|note|reminder|update|correction|date|day|time|new|until|till|back|"
          rf"up|take|place|held|happen\w*|{_WEEKDAY[:-2]})\b")
_GAP = r"[\s,:|()*\u2013-]+"
_MAYBE = re.compile(r"(?i)\b(?:not|\w+n't|still|if|unless|may|might|could|would|should|in case|maybe|possibl[ey]|"
                    r"tentative\w*|considering|likely|back on|by mistake|in error|rain date)\b")
_WILL_NOT = re.compile(r"(?i)\b(?:(?:will|can) ?not|won't|can't)\b(?! be (?:cancel|mov|resch|postp|chang))")
_GOES_ON = re.compile(r"(?i)(?:it|this|that|we|(?:the |its |our )?new (?:date|day|time)|instead)\b")
_NEARBY = re.compile(rf"(?i)\b(?:today|tonight|tomorrow|week|month|{_WEEKDAY})")
_PUT_OFF = re.compile(r"(?i)\b(?:postpon\w+|put off|on hold)\b")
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


def _on(m, day: date) -> bool:
    """A date as written is this day, its weekday too."""
    return _is(m, day) and (not m[1] or m[1].lower()[:3] == f"{day:%a}".lower())


def says(text: str, what: str) -> str:
    """The sentences and list lines that say this very thing is moved or called off. "" when one of them may be about
    something else ("the concert rehearsal"), says only maybe, or gives more days than dates."""
    text, what = (re.sub(r"['\u2019]s\b", "", x).replace("\u2019", "'") for x in (text, what))
    name = re.compile(r"\b" + r"\W+".join(re.escape(mail_dates._stem(w)) + r"(?:e?s|e|y|ies|ing|ed)?" for w in re.findall(
        r"\w+", what.casefold())) + r"\b", re.I)
    out, last = [], False                      # last: the line before told it
    for part in _sentences(text):
        t = re.sub(r"\b\d{1,2} ?[-\u2013] ?qq", "qq", _CLOCK.sub(" qq ", _DATE.sub(" qq ", part)))
        named, tells = list(name.finditer(t)), re.search(rf"(?i)\b{_CHANGE}", t)
        last = last and bool(_GOES_ON.match(part) and (tells or "qq" in t))
        if not named and not last:
            continue
        if _MAYBE.search(_WILL_NOT.sub("", t)):
            return ""
        if named and not tells:
            continue
        if _SPAN.search(re.sub(r"\b(?:until|till)\b", "to", t)) or _NUMBER.search(_GRADES.sub(" ", t)):
            return ""
        for m in named:
            before, after = t[:m.start()], t[m.end():]
            if not (re.search(rf"(?i)(?:^|[,;|]|\b(?:{_PLAIN}|{_CHANGE}))\W*(?:{_LINK}\W*)*$", before)
                    and re.match(rf"(?i)\W*$|{_GAP}(?:{_PLAIN}|{_LINK}|{_CHANGE})", after)
                    and (re.match(rf"(?i)(?:{_GAP}(?:{_PLAIN}|{_LINK}))*{_GAP}{_CHANGE}", after)
                         or re.search(rf"(?i)\b{_CHANGE}(?:\s+(?:{_PLAIN}|{_LINK}))*\s*$", before))):
                return ""
        out, last = [*out, part], True
    return " ".join(out) if len(out) < 5 else ""


def change(m, what: str, day: date, it: dict) -> str:
    """What the email itself says of a move or a cancellation, kept with its row."""
    was, off, sure = str(it.get("was") or ""), it.get("cancelled") is True, it.get("sure") is True
    told = says(f"{m.subject}\n{m.lines}", what) if it.get("school") is True and _own(m) else ""
    if not off and not (sure and any(_on(d, day) for d in _DATE.finditer(told))):
        told = ""                              # a new day the email doesn't write
    return json.dumps({"was": written(m.text, was) if was != str(day) else "", "says": told, "moved": not off,
                       "old": was if not off else str(day) if sure else ""})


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
                    was, sure = r["shown"].get("was"), moved or r["shown"].get("old")
                    lines.append((self._line(r) if sure else render.escape(_title(r))) + (
                        f" (it was {_day(was)})" if was else ""))
                    self._set(r["key"], db, state="fam_ask" if moved else "fam_done", batch=mail + "m",
                              told_batch=mail + "m", told="", shown="")
                did = "moves this" if moved else "calls this off"
                text = (f"<b>An email {did}. I haven't changed Family:</b>\n"
                        + "\n".join(lines) + f"\nThe email says it's from: {render.escape(mine[0]['sender'])}\n")
                if moved:
                    self.md._post_card({"key": mail + "m"}, text + "Apply puts the new day on Family. If the old one "
                                       "is there, it stays until you take it off.", _ASK, db)
                else:
                    self._say(text + "If it's on Family, it's still there.", db)

    def _family(self) -> list | None:
        """[(day, HH:MM or "", item)] on Family from today, a year on; None when it can't be read."""
        out, start = [], self.local.replace(hour=0, minute=0, second=0, microsecond=0)
        try:
            read = self.md.family.items_between(start, start + mail_dates.AHEAD, self.md.tz)
        except Exception as e:                 # noqa: BLE001
            log.warning("school dates: Family read failed: %s", type(e).__name__)
            return None
        for item in read.items if read else []:
            when, timed = item.occ.start, not item.occ.all_day
            when = when.astimezone(start.tzinfo) if timed else when
            out.append((date(when.year, when.month, when.day), f"{when:%H:%M}" * timed, item))
        return out if read else None

    def _meant(self, row: dict, family: list) -> dict | None:
        """The one event this change can only mean, put on by this code from the same school's mail; None when no event
        or more than one could be meant."""
        e = row["shown"]
        if not e.get("says"):
            return None
        text, new, moved = e["says"], date.fromisoformat(row["day"]), e["moved"]
        mine, words, dates = self._names(row["what"]), self._names(text), list(_DATE.finditer(text))
        near = _NEARBY.search(_DATE.sub(" ", text))       # "tomorrow", "Friday": only the model says which day
        could, there = [], False
        for day, at, item in family:
            names = self._names(item.occ.summary)
            there = there or moved and day == new != e["old"] and names == mine
            if names & mine and (names <= mine or mine <= names or names <= words) and all(
                    _on(m, day) or moved and _on(m, new) for m in dates) and (
                    e["old"] == str(day) or not near and not e["old"]):
                could.append((day, at, item, names))
        could = [c for c in could if near or any(_on(m, c[0]) for m in dates)] or could
        times = _times(re.sub(r"(?i) ?[-\u2013] ?\d{1,2}(?::\d\d)? ?([ap]m)", r" \1", text)) - {"?", moved and row["at"]}
        if len(could) != 1 or could[0][3] != mine or (times and could[0][1] and could[0][1] not in times) or (
                there and could[0][0] != new):
            return None
        [(day, at, item, _)] = could
        uids = caldav._uids(item.data)
        put = [r for r in self._rows("state IN ('fam_live','family')") if _same_school(r["sender"], row["sender"]) and (
            "hm-" + r["key"] in uids or (r["state"], r["day"], _title(r)) == ("family", str(day), item.occ.summary))]
        return {"day": day, "at": at, "item": item, "row": put[-1], "same": moved and day == new and row["at"] in (None, "", at),
                "edited": not any(caldav._as_sent(item.data, self._ics(r, u)) for r in put for u in uids)} if put else None

    def _cards(self, rows: list[dict]) -> list[dict]:
        """One card for each change that can only mean one event. The rest, to be said."""
        family = self._family() if any(r["shown"].get("says") for r in rows) else []
        left, done = [], set()
        for row in sorted(rows, key=lambda r: r["state"] != "fam_moved") if family is not None else []:
            got = self._meant(row, family)
            if got is None or got["same"] and _PUT_OFF.search(row["shown"]["says"]):
                left.append(row)
                continue
            href, slot = got["item"].href, f"{row['day']}{row['at']}" if row["shown"]["moved"] else got["day"]
            sign = GROUP + hashlib.sha256(f"{href}|{slot}".encode()).hexdigest()[:20]
            if got["same"] or (_batch(row), href) in done or self._rows("told_batch=? AND created_at>?", sign, iso(
                    self.ledger.now() - timedelta(seconds=mail_dates.ASK_TTL_S))):
                self._set(row["key"], state="known")      # so already, or asked already
            elif not self._quiet([row, {"day": str(got["day"])}]):
                done.add((_batch(row), href))
                self._card(row, got, sign)
        return left

    def _card(self, row: dict, got: dict, sign: str) -> None:
        e, item, at = row["shown"], got["item"], row["at"] or got["at"]
        title, quote = render.escape(item.occ.summary), render.escape(e["says"][:300])
        now = f"{_day(str(got['day']))}{mail_dates._clock(got['at'])}: {title}\n"
        if e["moved"]:
            text = (f"<b>A school mail moves this. Move it on Family?</b>\nNow: {now}New: {_day(row['day'])}"
                    f"{mail_dates._clock(at)}: {title}\n" + "The email gives no new time.\n" * bool(at and not row["at"]))
        else:
            did = "puts this off, with no new day" if _PUT_OFF.search(quote) else "calls this off"
            text = f"<b>A school mail {did}. Take it off Family?</b>\n{now}"
        if got["edited"]:
            text += "Someone changed this event on Family since I put it on. " + (
                "It keeps their changes.\n" if e["moved"] else "Their changes go with it; Undo brings them back.\n")
        if not render.has_link(quote):
            text += f"The email says: \u201c{quote}\u201d\n"
        with self.ledger.tx() as db:
            self._set(row["key"], db, state="fam_ask", told="", told_batch=sign,
                      shown=json.dumps({**e, "card": [item.href, item.etag, item.occ.summary]}))
            self.md._post_card({"key": f"{GROUP}={row['key']}"}, f"{text}Sent from: {render.escape(row['sender'])}", (
                ("Move it" if e["moved"] else "Take it off", "mail_dates_family"), ("Leave it", "mail_dates_skip")), db)

    def _tapped(self) -> None:
        """A change he tapped: Family is read again, and only the event on his card, unchanged since, is handed over."""
        rows = self._rows("state='fam_tap'")
        family = self._family() if rows else None
        for row in rows if family is not None else []:
            e = row["shown"] = json.loads(row["shown"])
            got, after = self._meant(row, family), {"state": "fam_done"}
            occ = got and got["item"].occ
            if got and [got["item"].href, got["item"].etag, occ.summary] == e["card"] and self.md.change_family(
                    self._asks(row, got), f"From his mail, on the Family calendar: {occ.summary}"):
                if e["moved"]:                 # so a later mail finds it on its new day
                    after = {"state": "family", "what": got["row"]["what"], "kind": got["row"]["kind"],
                             "at": row["at"] or got["at"]}
                self._set(row["key"], **after)
                continue
            with self.ledger.tx() as db:
                self._set(row["key"], db, **after)
                self._say(f"It changed on Family since the card, so I left it alone: {render.escape(e['card'][2])}.", db)

    def _asks(self, row: dict, got: dict) -> dict:
        """The change as calendar_change.py takes it. It writes over the version it reads, then reads that back, so a move
        is one write: the event is never off both days."""
        occ, at, moved = got["item"].occ, row["at"] or got["at"], row["shown"]["moved"]
        first = last = row["day"] if moved else ""
        if moved and at:
            start = datetime.fromisoformat(f"{row['day']}T{at}").replace(tzinfo=ZoneInfo(self.md.tz))
            first, last = start.isoformat(), (start + (occ.end - occ.start if got["at"] else timedelta(hours=1))).isoformat()
        return {**dict.fromkeys(("days", "until", "location", "kind", "every"), ""), "calendar": "family", "start": first,
                "end": last, "op": "move" if moved else "remove", "title": occ.summary, "dates": str(got["day"])}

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

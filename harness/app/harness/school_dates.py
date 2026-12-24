"""Dates from the kids' school or a teacher go from his mail straight onto Family, with no tap (0.29.4).

His words, Dec 22: "Yes, no tap". DOCS.md (Dates from your mail) has the whole rule. The model reads whose it is; code
asks for a proven sender (proof) he lists (_trusted), a day and time the email writes out (stated), nothing like it
already (_seen), and the caps. States: NEW (just read), fam_ask (on a card), DONE's (being done, then done), fam_theirs
(changed by someone), fam_done (over).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from datetime import date, datetime, timedelta
from email.utils import parseaddr
from zoneinfo import ZoneInfo

from . import caldav, choices, ics_edit, imip, mail_dates, render
from .ledger import iso

log = logging.getLogger(__name__)

MAX_ITEMS, MAIL_CAP, DAY_CAP = 15, 10, 15      # read from an email, added from it, added in a day
FAR = timedelta(days=180)             # for a date with no year
TAPPED = "mail_school_tapped:"        # + a row's key: his tap put it on, so no recheck (round 1)
UNREAD = "mail_unread"                # [{"why", "sender", "subject", "days", "soon"}]: see _unread
_WHY = {"private": "Not read, as it has something private about school in it", "failed": "I couldn't read this email",
        "one": "This email from school isn't plainly to all families, so it wasn't sent to be read",
        "named": "This email names one of your children, so it wasn't sent to be read",
        "undated": "This school email is about today or a week, or says something is off or moved, but gives no day to come",
        "below": "Only a part of this email that isn't sent to be read gives a day, such as a quoted email, a "
                 "signature or a video call's details"}
_UNSET = ("School emails stay on the Pi, unread, while this App doesn't have your children's first names (its option "
          "<b>children</b>). Nothing from them goes on a calendar.")
_FOLDED, _UNSET_SAID = "mail_unread_folded", "mail_children_unset_said"     # when each was last said
# Words that leave a day open (_held), the start of a sentence on the one before it, and words on every day in an email.
_IF = re.compile(r"(?i)\b(?:if|unless|whether|provid(?:ed|ing)|assuming|depend\w*|in case|as long as|might|could|maybe|perhaps|"
                 r"likely|probabl[ey]|possibl[ey]|expected|propos\w+|hop(?:e|ing) to(?! see)|tentativ\w*|provisional\w*|"
                 r"(?:rain|snow|back-?up|make-?up) ?(?:date|day)s?|weather|pending|subject to|unconfirmed|t\.?b\.?[acd]|"
                 r"to be (?:confirmed|announced|determined|decided)|(?-i:may)|may (?=be|change|move|need|have))\b")
_IT = re.compile(r"(?i)\W*(?:it|they|this|that|these|those|both)\b")
_ALL = re.compile(r"(?i):$|\b(?:dates|events|schedule|calendar|plans)\b")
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
# Mail many share: list only an exact address there.
_SHARED = frozenset((
    "gmail googlemail google googlegroups groups icloud me mac aol ymail mail proton protonmail pm fastmail "
    "hey zoho tutanota yandex gmx yahoo hotmail outlook live msn comcast xfinity verizon att sbcglobal bellsouth "
    "cox spectrum rr optonline earthlink onmicrosoft microsoft parentsquare classdojo remind schoology "
    "instructure powerschool schoolmessenger infinitecampus blackboard blackbaud myschoolapp finalsite edlio apptegy "
    "thrillshare smore seesaw bloomz talkingpts peachjar signupgenius jotform eventbrite "
    "evite teamsnap mailchimp mailchimpapp mcsv mcdlv rsgsv constantcontact ccsend sendgrid amazonses mailgun "
    "sparkpostmail hubspot substack brevo mailerlite createsend salesforce zendesk "
    "freshdesk helpscout wix squarespace weebly wordpress tuta mailbox posteo t-online freenet laposte wanadoo "
    "libero btinternet talktalk virginmedia ntlworld bigpond optusnet sympatico videotron naver hanmail rediffmail "
    "seznam runbox hushmail rocketmail netzero centurylink windstream roadrunner embarqmail juno lycos qq 163 126").split())
# A dated line that reads on: it ends mid-sentence, or says the thing spans days (round 1; base forms, round 2).
_TAIL = (r"(?:,|\b(?:and|the|a|an|or|at|in|on|to|from|for|of|by|with|into|onto|over|after|before|during|between|about|"
         r"around|near|until|till|through|thru))\s*$")
_SPANS = r"\b(?:(?:open|close|run|end|begin|start)s?|kicks off|on display|comes down|last day|through|until)\b"
_ON = re.compile(rf"(?i){_TAIL}|{_SPANS}")
_LEADS = re.compile(rf"(?i){_TAIL}|{_SPANS}\W*$")       # an undated line that reads on into the next
_HEAD = {"added": "From school mail, now on Family",
         "there": "Already on your calendars",
         "theirs": "Left as it is on Family, since someone changed it",
         "unsure": "Not confirmed on Family, so don't count on it",
         "passed": "Its day went by and I never saw it on Family",
         "stuck": "Couldn't take this off Family; it may still be there",
         "unchecked": "Its day went by while Family couldn't be read, so don't count on it"}


def proof(raw: bytes) -> str:
    """The address Gmail proves this email is from, when it is that sender's own new message; else ""."""
    try:
        (addr, _, proven), msg = imip.sender(raw), imip._read(raw)
        passed_on = any(msg.get(h) for h in ("In-Reply-To", "References", "Resent-From", "List-Post", "List-Id")) or (
            bool(msg.get("Sender")) and parseaddr(str(msg.get("Sender")))[1].lower() != addr)
        return addr if proven is True and not passed_on else ""
    except Exception:                          # noqa: BLE001
        return ""


def shared(addr: str) -> bool:
    """Whether this address is on a mail service or platform many senders share."""
    return not _SHARED.isdisjoint(addr.rpartition("@")[2].split(".")[:-1])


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


def _parts(text: str) -> list[tuple[str, bool]]:
    """Each sentence, with a stop, or line, without, and whether it can be a line of a list. A dated line that reads
    on (_ON), or that an undated line before it reads into (_LEADS), is running text, with the next line joined to it;
    so is a paragraph's line with no stop that runs on to one with a stop (round 2)."""
    lines, out, i = [" ".join(line.split()) for line in _undotted(text).splitlines()], [], 0
    stop, wrap = re.compile("[.!?]( |$)"), set()
    for j in range(len(lines) - 1, 0, -1):
        if lines[j - 1] and not stop.search(lines[j - 1]) and (j in wrap or stop.search(lines[j])):
            wrap.add(j - 1)
    while i < len(lines):
        s, i, row = lines[i], i + 1, i not in wrap
        prev = next((x for x in reversed(lines[:i - 1]) if x), "")
        if _DATE.search(s) and not _DATE.search(prev) and _LEADS.search(prev):
            row = False
        if _DATE.search(s) and _ON.search(s):
            while i < len(lines) and not lines[i]:
                i += 1
            s, i, row = f"{s} {lines[i] if i < len(lines) else ''}".strip(), i + 1, False
        row = row and not re.search("[.!?]( |$)", s)
        out += [(p, row) for p in re.split("(?<=[.!?]) ", s + "." * (not row and s[-1:] not in tuple(".!?")))]
    return out


def _list(parts: list[tuple[str, bool]], i: int) -> int:
    """How many dated lines the list holding line i has: dated lines next to each other, blank lines between them
    allowed; any other line ends it (round 2)."""
    def fits(p, row):
        return row and (not p or _DATE.search(p))
    lo, hi = i, i
    while lo > 0 and fits(*parts[lo - 1]):
        lo -= 1
    while hi + 1 < len(parts) and fits(*parts[hi + 1]):
        hi += 1
    return sum(bool(_DATE.search(p)) for p, _ in parts[lo:hi + 1])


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


def stated(text: str, day: date, at: str, today: date, what: str = "", others=(), subject: str = "") -> bool:
    """Whether the email writes this day (with no year it's near) only on lines of one list of three or more dated lines,
    with no other day, every day up to the lines next to it and where it's named accounted for, and on exactly one
    line with its words and its time (or, on a line with no time, none)."""
    parts = [(" ".join(_undotted(subject).split()), None)] * bool(subject) + _parts(text)
    dated, names, hits = [i for i, (p, _) in enumerate(parts) if _DATE.search(p)], mail_dates._names, []
    for i in dated:
        part, row = parts[i]
        own = [m for m in _DATE.finditer(part) if _is(m, day)]
        if not own:
            continue
        if row is False or row and _list(parts, i) < 3 or not _accounted(f"{what}: {part}", day, what, ()):
            return False
        a, b = max((j for j in dated if j < i), default=0), min((j for j in dated if j > i), default=len(parts))
        if any(_OPEN.search(part[:m.start()]) for m in own) or not all(
                _accounted(p, day, what, others) for j, (p, _) in enumerate(parts) if a <= j <= b or names(what) <= names(p)):
            return False
        times = _times(part)
        if row and names(what) and names(what) <= names(part) and "?" not in times and (at in times if times else not at):
            hits.append(day - today <= FAR or any(m[8] or m[9] for m in own))
    return hits == [True] and not _held(parts, day, what)


def _held(parts, day: date, what: str) -> bool:
    """Whether anything conditional stands by this day: in a sentence or line that gives it or names the thing, in one
    after it that goes on about it, in a heading, or in one on all the dates."""
    names, on = mail_dates._names(what), False
    for p in [p for p, _ in parts if p]:
        on = bool(names & mail_dates._names(p) or any(_is(m, day) for m in _DATE.finditer(p)) or on and _IT.match(p))
        if _IF.search(p) and (on or _ALL.search(p)):
            return True
    return False


def listed(option, sender: str) -> tuple[bool, int]:
    """Whether school_senders names this address, or exactly its domain; and how many entries can't count."""
    entries = [e.removeprefix("@") for e in re.split(r"[\s,;]+", str(option or "").lower()) if e]
    fit = [e for e in entries if imip._ADDRESS.fullmatch(e) or imip._DOMAIN.fullmatch(e) and not shared("@" + e)]
    return bool(sender) and (sender in fit or sender.rpartition("@")[2] in fit), len(entries) - len(fit)


def shown(m, what: str, day: date, at: str, today: date, others) -> bool:
    """Everything the email itself must show."""
    return bool(m.proven and m.proven == mail_dates.sender_of(m.sender) and not _PASSED_ON.match(m.subject)
                and not m.cut and not _QUOTED.search(m.text) and not _ODD_TITLE.search(what)
                and stated(m.lines, day, at, today, what, others, m.subject))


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
        self.warned = None                        # the school_senders value last logged

    def _option(self, name: str):
        try:
            with open(os.path.join(self.md.data_dir, "options.json"), encoding="utf-8") as f:
                return json.load(f).get(name)
        except (OSError, ValueError, AttributeError):
            return None

    def option_on(self) -> bool:
        """On unless he turned it off."""
        return self._option("school_dates") is not False

    def _trusted(self, sender: str) -> bool:
        """Listed in school_senders: only that lets a school's dates go on with no tap (round 2: never a tap)."""
        option = self._option("school_senders")
        ok, unused = listed(option, sender)
        if unused and option != self.warned:  # once for each value, never which
            self.warned = option
            log.warning("school_senders: %d not used (a domain many senders share, like a mail service or a school mail "
                        "platform, is refused: list the exact address there)", unused)
        return ok

    def children(self) -> list[str]:
        """The children's first names, from the App's option. Never shown or logged."""
        return re.findall(r"\w[\w'\u2019-]+", str(self._option("children") or ""))

    def _rows(self, where: str, *args) -> list[dict]:
        return [dict(r) for r in self.ledger.db.execute(f"SELECT * FROM mail_dates WHERE {where} ORDER BY day, rowid",
                                                        args)]

    def _set(self, key: str, db=None, **cols) -> None:
        if db is None:
            with self.ledger.tx() as db:
                return self._set(key, db, **cols)
        db.execute(f"UPDATE mail_dates SET {', '.join(c + '=?' for c in cols)} WHERE key=?", (*cols.values(), key))

    def keep(self, key: str, f, db) -> None:
        """A date just read that may go on, or a change to one (_changed). `shown` keeps a move's old day."""
        if self.option_on() and self.md.family_on():
            db.execute("UPDATE mail_dates SET state=?, shown=?, told=? WHERE key=? AND state='found'",
                       ("fam_cancel" if f.cancelled else "fam_moved" if f.moved else "fam_new", f.was,
                        "unproven" if f.change and not f.proven else "", key))
        elif f.cancelled:
            self._set(key, db, state="skipped")

    def run(self, *, on: bool) -> None:
        """Not `on` (stopped, or mail dates off): only his Undo."""
        self.local = self.ledger.now().astimezone(ZoneInfo(self.md.tz))
        self.today = self.local.date().isoformat()
        if on and self.md.chat_id is not None:
            self._unread()
        on = on and self.md.family_on() and self.md.chat_id is not None
        if on:
            self._plan()
        for row in self._rows(_WORKING):
            if on or row["state"] == "fam_undo":
                self._work(row)
        self._tell()

    def lists(self, m) -> bool:
        return self._trusted(mail_dates.sender_of(m.sender))

    def _unread(self) -> None:
        """Emails no model read that he should know of (mail_dates._collect keeps them in UNREAD): each said once. One
        about today or tomorrow, or with something off, is said at once; the rest in one message a day. While the children's
        names aren't in the option, one line a week stands for all of them."""
        kept = json.loads(self.ledger.get_meta(UNREAD) or "[]")
        if not kept or self.local.hour >= 22 or self.local.hour < 7:
            return
        rest = [u for u in kept if u["why"] != "unset"]
        near = {self.today, (self.local + timedelta(days=1)).date().isoformat()}
        now = [u for u in rest if u["soon"] or near & set(u["days"])]
        left, said = [u for u in rest if u not in now], self.ledger.meta_time(_UNSET_SAID)
        fold = left if self.ledger.get_meta(_FOLDED) != self.today else []

        def shown(u):
            return (f"<b>{_WHY[u['why']]}:</b> {render.escape(u['subject'])}\nFrom: {render.escape(u['sender'])}"
                    + (f"\nIt writes {', '.join(map(_day, u['days'][:10]))}." if u["days"] else ""))
        with self.ledger.tx() as db:
            if len(rest) < len(kept) and (said is None or self.ledger.now() - said >= timedelta(days=7)):
                self.ledger.set_meta(_UNSET_SAID, iso(self.ledger.now()), db)
                self._say(_UNSET, db)
            for part in [[u] for u in now] + [fold[i:i + 5] for i in range(0, len(fold), 5)]:    # five fit in one message
                self._say("\n\n".join(map(shown, part)) + "\n\nNone of this went on a calendar.", db)
            if fold:
                self.ledger.set_meta(_FOLDED, self.today, db)
            self.ledger.set_meta(UNREAD, json.dumps([] if fold else left), db)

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
        midnight = iso(self.local.replace(hour=0, minute=0, second=0, microsecond=0))   # both in UTC: iso
        today = len(self._rows("batch LIKE ? AND wrote_at>=?", GROUP + "%", midnight))
        sender = (rows + close)[0]["sender"]  # one for all of them: _batch
        trusted, on = self._trusted(sender), self.option_on()
        go = on and trusted and len(rows) <= MAIL_CAP and today + len(rows) <= DAY_CAP
        if go:
            ask, batch = close, mail + "n"
            why = "One by that name is there at another time. Apply puts this on Family too"
        else:
            ask, batch = sorted(rows + close, key=lambda r: r["day"]), mail
            why = "School dates ask first while school_dates is off. Apply puts it on Family" if not on else (
                "That's more than I add without asking. Apply puts it on Family") if trusted else (
                "This address isn't in school_senders. Apply puts these dates on Family and trusts no one. A school's "
                "dates go on by themselves once its address is in the list; any other sender asks every time")
        with self.ledger.tx() as db:
            for row in rows if go else []:
                self._set(row["key"], db, state="fam_add", batch=mail, told_batch=mail, told="school_added",
                          wrote_at=iso(now))
            for row in ask:
                self._set(row["key"], db, state="fam_ask", batch=batch, told_batch=batch, told="", wrote_at="")
            if ask:
                self.md._post_card({"key": batch}, "<b>From school mail, for the Family calendar?</b>\n"
                                   + "\n".join(map(self._line, ask)) + f"\nSent from: {render.escape(sender)}\n{why}."
                                   " Leave it puts it on no calendar.", _ASK, db)

    def _there(self, row: dict, skip=frozenset()) -> tuple[str | None, list]:
        """On his calendars: "there"; "close" (that name, another time or number); "" or None (unread). And the day.
        Events with a uid in `skip` aren't read."""
        on = self.md._on_calendars(row, skip)
        day = self.md._on_day(self.md.address(), date.fromisoformat(row["day"]), skip) if on is not None else None
        if day is None:
            return None, []
        if not on:
            return "" if on is False else "unclear", day
        mine, slot = self._names(row["what"]), self._slot(row)
        return "there" if any(self._names(t) == mine and (not slot or s == slot) for t, s in day) else "close", day

    def _slot(self, row: dict) -> datetime | None:
        at = mail_dates._at(row)
        return datetime.fromisoformat(f"{row['day']}T{at}").replace(tzinfo=ZoneInfo(self.md.tz)) if at else None

    def _seen(self, row: dict, write: bool = False) -> str | None:
        """"there" (or dealt with before), "close", "unclear" (something might be it), "clear" or None. At a `write`,
        its own email's other dates don't count, nor their events: only by the uid this wrote each (round 2)."""
        mail, args = f"day=? AND key<>? AND state NOT IN {NEW}", [row["day"], row["key"]]
        skip = frozenset()
        if write:
            own = "message_id=? AND sender=? AND key<>?", row["message_id"], row["sender"], row["key"]
            skip = frozenset("hm-" + r["key"] for r in self._rows(*own))
            mail, args = mail + " AND NOT (message_id=? AND sender=?)", args + [row["message_id"], row["sender"]]
        out, day = self._there(row, skip)
        mine, slot = self._names(row["what"]), self._slot(row)
        if out != "" or not mine:
            return "unclear" if out == "" else out
        out = "clear"
        # And what his mail gave before, even if undone or left off.
        for title, start, state in [(t, s, "") for t, s in day] + [
                (r["what"], self._slot(r), r["state"]) for r in self._rows(mail, *args)]:
            names = self._names(title)
            if names == mine and state != "fam_done":
                if not (slot and start) or (state and start == slot):
                    return "there"
                out = "close"
            elif out == "clear" and (names & mine or (slot and start and abs(start - slot) <= mail_dates.NEAR)):
                out = "unclear"
        return out

    def _changed(self) -> None:
        """A later mail's moves and cancellations change nothing: one message for each kind says what they are, and Apply
        puts a move's new day on."""
        rows = self._rows("state IN ('fam_moved','fam_cancel') AND day>=?", self.today)
        for mail, state in {(_batch(r), r["state"]): 1 for r in rows}:
            mine = [r for r in rows if (_batch(r), r["state"]) == (mail, state)]
            if self._quiet(mine):
                continue
            moved, lines = state == "fam_moved", []
            with self.ledger.tx() as db:
                for r in mine:
                    lines.append(self._line(r) + (f" (it was {_day(r['shown'])})" if r["shown"] else ""))
                    self._set(r["key"], db, state="fam_ask" if moved else "fam_done", batch=mail + "m",
                              told_batch=mail + "m", told="", shown="")
                did = "moves this" if moved else "calls this off"
                text = (f"<b>A school mail {did}. I haven't changed Family:</b>\n"
                        + "\n".join(lines) + f"\nThe email says it's from: {render.escape(mine[0]['sender'])}\n"
                        + ("Gmail couldn't prove that sender, so it isn't proven.\n" if mine[0]["told"] == "unproven" else ""))
                if moved:
                    self.md._post_card({"key": mail + "m"}, text + "Apply puts the new day on Family. If the old one "
                                       "is there, it stays until you take it off.", _ASK, db)
                else:
                    self._say(text + "If it's on Family, it's still there.", db)

    def _work(self, row: dict) -> None:
        key, state, now = row["key"], row["state"], self.ledger.now()
        if now - self.tried.get(key, now - timedelta(days=1)) < timedelta(minutes=1):
            return
        self.tried[key] = now
        if state == "fam_add" and row["day"] < self.today:      # never a past event: told what a read finds
            out, body = self.md.family.fetch(self.md.family.href_for("hm-" + key))
            on = out.kind == "ok" and "hm-" + key in caldav._uids(body)
            if on or out.kind in ("ok", "gone"):                  # a plain answer either way
                self._set(key, state="fam_live" if on else "fam_done", told=row["told"] if on else "school_passed")
            elif now - datetime.fromisoformat(row["wrote_at"]) >= mail_dates.RETRY_FOR:   # unread: kept, with Undo
                self._set(key, state="fam_live", told="school_unchecked")
            return
        got = self._step(row)
        if got == "ask":                                          # back to a card, by _plan
            self._set(key, state="fam_new", told="", wrote_at="", told_batch="")
            return
        if got == "unsure" and now - datetime.fromisoformat(row["wrote_at"]) < mail_dates.RETRY_FOR:
            return
        after = {"done": DONE[state], "there": "known"}.get(got, "fam_live" if state == "fam_add" else "fam_theirs")
        if state == "fam_undo" and got == "unsure":             # still live, for a later Undo
            after, got = "fam_live", "stuck"
        self._set(key, state=after, told=row["told"] if got == "done" else "school_" + got if got in _HEAD else "")

    def _step(self, row: dict) -> str:
        """Put on or taken off, read before and after: "done", "there" (already), "theirs" (edited), "unsure", or "ask"
        when one no tap approved may no longer go on by itself (the option, the sender's trust, or a conflict)."""
        # One address each, so a lost answer makes no second event.
        uid, day = "hm-" + row["key"], date.fromisoformat(row["day"])
        start = self.md._start_at(row, day)
        end = start + timedelta(hours=1) if start else day + timedelta(days=1)
        ics = ics_edit.build(uid, _title(row), start or day, end, "", "", self.md.tz, self.ledger.now())
        client, add = self.md.family, row["state"] == "fam_add"
        auto = add and not self.ledger.get_meta(TAPPED + row["key"])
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
                if auto and not (self.option_on() and self._trusted(row["sender"])):
                    return "ask"
                seen = self._seen(row, True) if auto else self._there(row)[0]    # "close" was his to say
                if seen in ("there", None):
                    return seen or "unsure"
                if auto and seen != "clear":
                    return "ask"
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
        """Whether it's night and none of these is for the next day (one gone by waits for the morning)."""
        late = self.local.hour >= 22
        return (late or self.local.hour < 7) and not any(
            self.today <= r["day"] <= (self.local + timedelta(days=late)).date().isoformat() for r in rows)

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
                return "Undoing that on Family now." if gone else "That's already undone."
            apply = kind == "mail_dates_family"
            asked = self._rows("told_batch=? AND state='fam_ask'", batch)
            if not asked:
                return "That one's already settled."
            for row in asked:
                self._set(row["key"], db, **({"state": "fam_add", "told": "school_added", "wrote_at": now} if apply else
                                             {"state": "skipped"}))
                if apply:                                         # these dates only: no one is trusted
                    self.ledger.set_meta(TAPPED + row["key"], "1", db)
        return "Putting that on Family now." if apply else mail_dates.LEFT_OFF

"""Dates from the kids' school or a teacher go from his mail straight onto Family, with no tap (0.29.4, moves 0.29.5).

His words, Dec 22: "Yes, no tap". DOCS.md (Dates from your mail) has the whole rule. The model reads whose it is; code
asks for a proven sender (proof) he trusts (_trusted), a day and time the email writes out (stated), nothing like it
already (_seen), and the caps. Anything else keeps its card. States: NEW (just read), fam_ask (on a card), DONE's (being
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

from . import caldav, ics_edit, imip, mail_dates, render
from .ledger import iso

log = logging.getLogger(__name__)

MAX_ITEMS, MAIL_CAP, DAY_CAP = 15, 10, 15      # read from an email, added from it, added in a day
FAR = timedelta(days=180)             # for a date with no year
SENDER = "mail_school_sender:"        # + an address: "1" let through, "ask" since an Undo
GROUP = "school:"                     # + a hash: one email from one sender
NEW = ("fam_new", "fam_moved", "fam_cancel")
DONE = {"fam_add": "fam_live", "fam_off": "fam_gone", "fam_undo": "undone"}
_WORKING = f"state IN {tuple(DONE)}"
_PASSED_ON = re.compile(r"(?i)^\s*(re|fwd?|aw)\s*:")
_QUOTED = re.compile(r"(?i)\bon .{4,120}? wrote:|\b(original|forwarded) message\b|"
                     r"\bfrom: .{3,120}? (sent|date|to|subject): ")
_REPEATS = re.compile(r"(?i)\b(every|each|daily|(mon|tues|wednes|thurs|fri)days|"
                      r"weekly(?! (news|update|note|e-?mail)))\b")
_ODD_TITLE = re.compile(r"\d[\d\s().-]{5,}\d|@|www\.")
_WEAK = frozenset({"school", "class", "clas", "grade", "student", "kid"})
_MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
_MONTH = f"({'|'.join(_MONTHS)})" + r"(?:r?uary|ch|il|(?<=ju[nl])[ey]|ust|t(?:ember)?|(?:o|em)ber)?\b"
_WEEKDAY = r"(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\b"
_DATE = re.compile(rf"(?<![\w/:-])(?:({_WEEKDAY}),? (?:the )?)?(?:{_MONTH} ?(\d{{1,2}})(?:st|nd|rd|th)?|"
                   rf"(\d{{1,2}})(?:st|nd|rd|th)? (?:of )?{_MONTH}(?! \d{{1,2}}\b)|(\d{{1,2}})/(\d{{1,2}}))(?!\d|:\d)"
                   r"(?:,? ?/?20(\d\d)\b|/(\d\d)\b)?(?!/\d)", re.I)
_TO = r"(?:-|\u2013|\u2014|to|through|thru|until|till)"
_HOUR = r"(?:(noon|midnight)\b|(\d{1,2})(?::(\d\d))?(?:\s*([ap])m\b)?)"
_CLOCK = re.compile(rf"(?<![\w:/.$#]){_HOUR}(?:\s*{_TO}\s*{_HOUR})?(?![\d:/])", re.I)
_END = re.compile(r"[.!?;]\s|\s[\u2022\u00b7|*]\s")   # of a sentence or list item
_EVENING = re.compile(r"(?i)\b(evening|night|tonight|dinner)s?\b|\d ?pm\b")
# Words of a move, and the end of one: "is now", "has moved to" just before a day.
_BE = r"(?: (?:has|have|is|are|was|were|will|be|been))*"
_MOVED = "(?:moved|changed|rescheduled|postponed|switched|pushed|shifted)"
_NOW = rf"{_BE} (?:now|{_MOVED}(?: back| up)? (?:to|until|for))"
_MOVING = re.compile(rf"(?i)\b(?:now|{_MOVED}\b.{{0,40}} (?:to|until|for))(?: on)?(?: the)? $")
# A move said of one name with its old day and its new one: "<name> has moved from X to Y", "<name> on X is now Y".
_LED = r"(?P<led>^|[.,:;!?] |\bthat )(?:(?:the|our|your|this) )?"
# More days than one: "Dec 7-11", "Dec 7 and 8"; "from", "Monday to" before one.
_MORE = re.compile(rf"\s*(?:{_TO}|and|&|,|or|/|\+)\s*(?:the\s+)?(\d{{1,2}})(?:st|nd|rd|th)?(?!\w|:\d)"
                   r"(?!\s*(?:grade|period))", re.I)
_BEFORE = re.compile(rf"(?:\b(?:from|between|through|thru|until|till|since|starting|beginning)(?: on)?(?: the)?|"
                     rf"(?:\b{_WEEKDAY}|\d)\s*{_TO})\s*$", re.I)
# Words that name nothing: two days with only these between them are one thing's.
_LINKS = frozenset((
    "a also and are at be been between but changed date day days from has have is it its moved new not now of on or "
    "postponed pushed rescheduled shifted switched the then to through thru till until was will begins closes "
    "continues ending ends finishes goes lasts opens runs starts again back up").split())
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
_HEAD = {"added": "From school mail, now on Family", "moved": "Moved on Family, by a later school mail",
         "cancelled": "Off Family now, called off by a later school mail",
         "kept": "Called off by a later school mail, but someone changed it on Family, so I left it there",
         "there": "Already on your calendars",
         "theirs": "Left as it is on Family, since someone changed it",
         "unsure": "Not confirmed on Family, so don't count on it"}


def proof(raw: bytes) -> str:
    """The address Gmail proves this email is from, when it is that sender's own new message; else ""."""
    try:
        (addr, _, proven), msg = imip.sender(raw), imip._read(raw)
        passed_on = any(msg.get(h) for h in ("In-Reply-To", "References", "Resent-From", "List-Post"))
        return addr if proven is True and not passed_on else ""
    except Exception:                          # noqa: BLE001: odd headers prove nothing
        return ""


def _minute(word, h, m, half) -> int:
    if word:
        return 720 * (word.lower() == "noon")
    return int(h) % 12 * 60 + int(m or 0) + 720 * (half in ("p", "P"))


def _starts(text: str, near: int, evening=None) -> set[str]:
    """When each time within 80 characters of `near` starts, as HH:MM. One without AM or PM is what school hours leave
    (8:00 to 11:59 morning, 12:00 to 3:59 afternoon), or isn't plain, as when anything there is of an evening."""
    out = set()
    for c in _CLOCK.finditer(text):
        t, end, h, colon = _minute(*c.groups()[:4]), c[5] or c[8], int(c[2] or 12), c[3]
        if min(abs(c.start() - near), abs(c.end() - near)) > 80 or int(colon or 0) > 59 or h > 23:
            continue
        if not (c[1] or c[4]):
            if end:                                    # "11-1 PM" is from 11 AM: the last such hour before its end
                stop = _minute(*c.groups()[4:]) or 1440
                t = max((x for x in (t, t + 720) if x < stop), default=-1)
            elif colon and h > 12:
                t += 720
            elif colon and not evening and (h > 7 or 0 < h < 4):
                t += 720 * (h < 4 or h == 12)
            else:
                continue
        if t >= 0 and (0 < h < 13 or not (c[4] or end)):
            out.add(f"{t // 60:02d}:{t % 60:02d}")
    return out


def _several(gaps: list[str], i: int, what: str) -> bool:
    """Whether this day is part of a range or a list of days, or not the only day the sentence gives the thing."""
    before, after = gaps[i], gaps[i + 1]
    if (more := _MORE.match(after)) and not ((c := _CLOCK.match(after, more.start(1))) and _starts(c[0], 0)):
        return True
    for gap in gaps[max(i, 1):min(i + 2, len(gaps) - 1)]:
        words = set(re.findall(r"[a-z]+", _CLOCK.sub(" ", gap.lower())))
        own = words & set(re.findall(r"[a-z]+", what.lower())) - _LINKS
        if words - own <= _LINKS and (not own or re.search(rf"(?i){_NOW}", gap)):
            return True
    return bool(_BEFORE.search(before) or re.search(r"(?i)\bweek of (the )?$", before)
                or re.search(r"(?i)^((?! and ).)*( and( \w+){0,2})? (through|thru|until|till) $", after))


def _is(m, day: date) -> bool:
    """Whether a date as written is this day, its weekday aside."""
    month, year = m[2] or m[5], m[8] or m[9]
    month = _MONTHS.index(month.lower()[:3]) + 1 if month else int(m[6])
    return (month, int(m[3] or m[4] or m[7])) == (day.month, day.day) and (not year or year == f"{day:%y}")


def _undotted(text: str) -> str:
    """Without the dots that end no sentence: "6 p.m.", "Dec. 10"."""
    text = re.sub(r"(?i)\b([ap])\.\s?m\b\.?", r"\1m", text)
    return re.sub(rf"(?i)\b({_MONTH}|{_WEEKDAY})\.", r"\1", text)


def written(text: str, day: str) -> str:
    """This day, when the email writes it as a date; else ""."""
    try:
        return day if any(_is(m, date.fromisoformat(day)) for m in _DATE.finditer(_undotted(text))) else ""
    except ValueError:
        return ""


def _settled(text: str, what: str, day: date, was: str) -> tuple[str, str]:
    """The text without the old day of this thing's move to `day`, and `was` when that is the old day it gives."""
    name, a_day, fits = r"\W+".join(re.findall(r"\w+", what)), _DATE.pattern, []
    old = next((d for n in range(-FAR.days, FAR.days) if (d := day + timedelta(n)).isoformat() == was), None)

    def cut(m) -> str:
        if not _is(_DATE.match(text, m.end()), day):
            return m[0]
        x = _DATE.search(m[0])
        fits.append(old and _is(x, old) and (not x[1] or x[1].lower()[:3] == f"{old:%a}".lower()))
        return m["led"]
    text = re.sub(rf"{_LED}(?:{name}(?:{_BE} {_MOVED} from {a_day},? to|,?(?: on)? {a_day},?{_NOW})|"
                  rf"{a_day} {name}{_NOW})(?: on)? (?={a_day})", cut, text, flags=re.I)
    return text, was if fits and all(fits) else ""


def stated(text: str, day: date, at: str, today: date, what: str = "", moved: bool = False) -> bool:
    """Whether the email writes out this one day, and this time as its own: a weekday or year beside it fits (with no
    year it's near), and it's no range, move (but a `moved` one) or "every"."""
    found = False
    for part in _END.split(text):
        hits = [m for m in _DATE.finditer(part) if (m[2] or m[5]) != "may"]    # "you may 5"
        gaps = [part[a:b] for a, b in zip([0] + [m.end() for m in hits], [m.start() for m in hits] + [len(part)])]
        late = _EVENING.search(f"{what} {part}")
        lead, tail = _starts(gaps[0], len(gaps[0]), late), _starts(gaps[-1], 0, late)
        for i, m in enumerate(hits):
            if not _is(m, day):
                continue
            if (m[1] and m[1].lower()[:3] != f"{day:%a}".lower()) or _several(gaps, i, what) or (
                    not moved and _MOVING.search(gaps[i])):
                return False
            if (not (m[8] or m[9]) and day - today > FAR) or _REPEATS.search(gaps[i][-60:] + " " + gaps[i + 1][:60]):
                continue
            # Of several days in a sentence, all have their times before them, or all after.
            own = lead | tail if len(hits) == 1 else set() if lead and tail else (
                _starts(gaps[i], len(gaps[i]), late) if lead else _starts(gaps[i + 1], 0, late))
            found = found or not at or at in own
    return found


def listed(option, sender: str) -> tuple[bool, int]:
    """Whether school_senders names this address, or exactly its domain; and how many entries can't count."""
    entries = [e.removeprefix("@") for e in re.split(r"[\s,;]+", str(option or "").lower()) if e]
    fit = [e for e in entries if imip._ADDRESS.fullmatch(e) or (
        imip._DOMAIN.fullmatch(e) and _SHARED.isdisjoint(e.split(".")[:-1]))]
    return bool(sender) and (sender in fit or sender.rpartition("@")[2] in fit), len(entries) - len(fit)


def shown(m, what: str, day: date, at: str, today: date, moved: bool, was: str) -> tuple[bool, bool]:
    """Whether the email itself shows everything it must; and for a move, whether it ties the old day to the new."""
    text, was = _settled(_undotted(m.text), what, day, was) if moved else (_undotted(m.text), "")
    return bool(m.proven and m.proven == mail_dates.sender_of(m.sender) and not _PASSED_ON.match(m.subject)
                and not _QUOTED.search(m.text) and not _ODD_TITLE.search(what)
                and stated(text, day, at, today, what, moved)), bool(was)


def _batch(row: dict) -> str:
    """One email from one sender: another's can carry the same Message-ID."""
    return GROUP + hashlib.sha256(f"{row['message_id']}|{row['sender']}".encode()).hexdigest()[:16]


def _day(d: str) -> str:
    return f"{date.fromisoformat(d):%a %b} {date.fromisoformat(d).day}"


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

    def _trusted(self, sender: str) -> bool:
        """Let through on its school card, or listed; not since an Undo. No other card's tap counts."""
        ok, unused = listed(self._option("school_senders"), sender)
        if unused:                                     # never which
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
        """A date just read that may go on by itself, or a change to one (_change). `shown` keeps a move's old day, and
        `batch` whether the change may be done, or only asked about."""
        if self.option_on() and self.md.family_on():
            db.execute("UPDATE mail_dates SET state=?, shown=?, batch=? WHERE key=? AND state='found'",
                       ("fam_cancel" if f.cancelled else "fam_moved" if f.moved else "fam_new", f.was,
                        ("do" if f.tied else "ask") if f.direct and f.change else "", key))
        elif f.cancelled:
            self._set(key, db, state="skipped")

    def run(self, *, on: bool) -> None:
        """Not `on` (stopped, or mail dates off): only his Undo."""
        on = on and self.md.family_on() and self.md.chat_id is not None
        self.local = self.ledger.now().astimezone(ZoneInfo(self.md.tz))
        self.today = self.local.date().isoformat()
        if on:
            self._plan()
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
                if row["batch"]:
                    self._change(row, row["state"] == "fam_moved")
            elif mail and _batch(row) != mail:
                continue                               # next tick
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
        sender = (rows + close)[0]["sender"]           # one for all of them: _batch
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
                                   " Leave it puts it on no calendar.",
                                   (("Apply", "mail_dates_family"), ("Leave it", "mail_dates_skip")), db)

    def _there(self, row: dict) -> tuple[str | None, list]:
        """This date on his calendars: "there"; "close" (that name, another time or number), so asked about; "" or
        None (unread). And the day."""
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
        """"there" (or dealt with before), "close" (_there), "unclear" (something might be it), "clear" or None."""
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
            if names == mine and state not in ("fam_gone", "fam_done"):
                if not (slot and start) or (state and start == slot):
                    return "there"
                out = "close"
            elif out == "clear" and (names & mine or (slot and start and abs(start - slot) <= mail_dates.NEAR)):
                out = "unclear"
        return out

    def _change(self, row: dict, moved: bool) -> None:
        """A trusted address's move or cancellation of the one event written here from its mail, by its exact name, day
        and time, is done. Short of that, a card asks for each event it may mean; with none, it's said (_changed)."""
        mine, words, do = self._names(row["what"]), mail_dates._words(row["what"]), row["batch"] == "do"
        day = row["day"] if not moved else row["shown"] if do else ""
        same = [r for r in self._rows("sender=? AND day>=? AND rowid<(SELECT rowid FROM mail_dates WHERE key=?) AND "
                                      f"(state IN ('fam_new','fam_live') OR {_WORKING})",
                                      row["sender"], self.today, row["key"])
                if self._names(r["what"]) & mine and day in ("", r["day"])]
        if any(r["state"] != "fam_live" for r in same):
            return                                     # next tick
        exact = [r for r in same if mail_dates._words(r["what"]) == words
                 and (moved or row["at"] in (None, "", r["at"]))]
        if not same:
            self._set(row["key"], batch="")
        elif len(exact) == 1 and do and self._trusted(row["sender"]):
            with self.ledger.tx() as db:
                self._swap(row, exact[0], moved, db)
        elif not self._quiet([row]):
            said, button = ("moves {} to {}", "Move it") if moved else ("calls off {}, {}", "Take it off")
            with self.ledger.tx() as db:
                self._set(row["key"], db, state="fam_ask", told="")
                for old in (exact or same)[:3]:
                    self.md._post_card(
                        {"key": f"{GROUP}{'m' if moved else 'c'}:{row['key']}:{old['key']}"},
                        f"<b>A school mail {said.format(render.escape(row['what']), _day(row['day']))}"
                        f"{mail_dates._clock(row['at'])}.</b>\nIs it this one on Family?\n{self._line(old)}\n"
                        f"Sent from: {render.escape(row['sender'])}\nLeave it changes nothing.",
                        ((button, "mail_dates_family"), ("Leave it", "mail_dates_skip")), db)

    def _swap(self, row: dict, old: dict, moved: bool, db) -> None:
        """The old day comes off, then a move's new day goes on (_work)."""
        at = row["at"] or old["at"]
        self._set(row["key"], db, state="fam_done", shown="")
        if moved and (row["day"], at) == (old["day"], old["at"]):
            return
        both = {"told_batch": _batch(row), "wrote_at": iso(self.ledger.now())}
        self._set(old["key"], db, state="fam_off", told="" if moved else "school_cancelled", shown=row["key"],
                  reads=0, **both)
        if moved:
            self._set(row["key"], db, state="fam_add", what=old["what"], kind=old["kind"], at=at,
                      batch=old["batch"], told="school_moved", shown=old["key"], **both)

    def _changed(self) -> None:
        """The moves and cancellations that fit no event written here change nothing: one message for each kind says
        what they are, and Apply puts a move's new day on."""
        rows = self._rows("state IN ('fam_moved','fam_cancel') AND COALESCE(batch,'')='' AND day>=?", self.today)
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
                        + "\n".join(lines) + f"\nThe email says it's from: {render.escape(mine[0]['sender'])}\n")
                if moved:
                    self.md._post_card({"key": mail + "m"}, text + "Apply puts the new day on Family. If the old one "
                                       "is there, it stays until you take it off.",
                                       (("Apply", "mail_dates_family"), ("Leave it", "mail_dates_skip")), db)
                else:
                    self._say(text + "If it's on Family, it's still there.", db)

    def _work(self, row: dict) -> None:
        key, state, now = row["key"], row["state"], self.ledger.now()
        # Half of a move goes on after the other half is off. If that was changed or taken off by someone, he's told.
        old = self._rows("key=?", row["shown"])[0] if state == "fam_add" and row["shown"] else {"state": ""}
        if old["state"] == "fam_theirs":
            self._set(key, **({"state": "fam_moved", "batch": "", "told": "", "told_batch": "", "shown": old["day"]}
                              if row["told"] else {"state": "fam_done"}))     # told is empty for an Undo
            return
        if old["state"] in DONE or now - self.tried.get(key, now - timedelta(days=1)) < timedelta(minutes=1):
            return
        if state == "fam_add" and row["day"] < self.today:
            self._set(key, state="fam_done", told="")
            return
        self.tried[key] = now
        got = self._step(row)
        if got == "unsure" and now - datetime.fromisoformat(row["wrote_at"]) < mail_dates.RETRY_FOR:
            return
        after = {"done": DONE[state], "there": "known"}.get(got, "fam_live" if state == "fam_add" else "fam_theirs")
        if got == "theirs" and state == "fam_off":
            got = "kept" if row["told"] else ""        # a move's own message says it (above)
        self._set(key, state=after, told=row["told"] if got == "done" else "school_" + got if got in _HEAD else "")

    def _step(self, row: dict) -> str:
        """The event put on or taken off, read before and after: "done", "there" (already), "theirs" (edited),
        "removed" (by someone) or "unsure"."""
        # One address for each date, so a lost answer never makes a second event.
        uid, day = "hm-" + row["key"], date.fromisoformat(row["day"])
        start = self.md._start_at(row, day)
        end = start + timedelta(hours=1) if start else day + timedelta(days=1)
        ics = ics_edit.build(uid, _title(row), start or day, end, "", "", self.md.tz, self.ledger.now())
        client, add = self.md.family, row["state"] == "fam_add"
        href = client.href_for(uid)
        for tried in (False, True):
            out, body = client.fetch(href)
            if out.kind == "ok" and add:
                return "done" if uid in caldav._uids(body) else "unsure"
            if out.kind == "gone" and not add:
                return "done" if tried or row["reads"] or row["state"] == "fam_undo" else "removed"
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
                self._set(row["key"], reads=1)
                client.remove_at(href, out.etag)
        return "unsure"

    def _say(self, text: str, db) -> None:
        self.ledger.enqueue(chat_id=self.md.chat_id, kind="reply", text=render.fit(text), db=db)

    def _line(self, row: dict) -> str:
        at = row["at"] if row["kind"] in mail_dates.TIMED else ""
        was = f" (it was {_day(self._rows('key=?', row['shown'])[0]['day'])})" if row["told"] == "school_moved" else ""
        return f"{_day(row['day'])}{mail_dates._clock(at)}: {render.escape(_title(row))}{was}"

    def _quiet(self, rows: list[dict]) -> bool:
        """Whether it's night and none of these is for the next day."""
        late = self.local.hour >= 22
        return (late or self.local.hour < 7) and min(r["day"] for r in rows) > (
            self.local + timedelta(days=late)).date().isoformat()

    def _tell(self) -> None:
        """One message for each email, once all its dates are settled."""
        for batch in {r["told_batch"]: 1 for r in self._rows("told LIKE 'school_%' AND state<>'fam_ask'")}:
            rows = self._rows("told_batch=?", batch)
            if any(r["state"] in DONE for r in rows) or self._quiet(rows):
                continue
            parts = []
            for told, head in _HEAD.items():
                lines = [self._line(r) for r in rows if r["told"] == "school_" + told]
                if lines:
                    parts.append(f"<b>{head}:</b>" + ("\n" if len(lines) > 1 else " ") + "\n".join(lines))
            undo = [r for r in rows if r["state"] == "fam_live" or r["told"] == "school_cancelled"]
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_dates SET told='' WHERE told_batch=?", (batch,))
                if undo:
                    self.md._post_card({"key": batch}, "\n".join(parts), (
                        ("Undo these" if len(undo) > 1 else "Undo", "mail_dates_undo"),), db)
                else:
                    self._say("\n".join(parts), db)

    def on_choice(self, kind: str, batch: str) -> str:
        """Undo (added comes off, moved or taken off goes back), Apply or Leave it."""
        now = iso(self.ledger.now())
        with self.ledger.tx() as db:
            if kind == "mail_dates_undo":
                gone = self._rows("(state='fam_live' AND (batch=? OR told_batch=?)) OR"
                                  " (state='fam_gone' AND told_batch=?)", batch, batch, batch)
                for row in gone:
                    self._set(row["key"], db, state="fam_undo" if row["state"] == "fam_live" else "fam_add", told="",
                              wrote_at=now)
                self.tried.clear()
                if not gone:
                    return "That's already undone."
                sender = gone[0]["sender"]
                self.ledger.set_meta(SENDER + sender, "ask", db)
                db.execute("UPDATE mail_dates SET told='' WHERE state='fam_ask' AND sender=?", (sender,))
                return f"Undoing that on Family now. School dates from {render.escape(sender)} ask you first again."
            apply = kind == "mail_dates_family"
            if batch.count(":") == 3:                  # a move or cancellation he was asked about (_change)
                if not apply:
                    return "Left Family as it is."
                _, what, key, old = batch.split(":")
                rows, olds = self._rows("key=? AND state='fam_ask'", key), self._rows("key=? AND state='fam_live'", old)
                if not rows or not olds:
                    return "That one's already settled."
                self._swap(rows[0], olds[0], what == "m", db)
                return "Changing that on Family now."
            asked = self._rows("told_batch=? AND state='fam_ask'", batch)
            if not asked:
                return "That one's already settled."
            for row in asked:
                self._set(row["key"], db, **({"state": "fam_add", "told": "school_added", "wrote_at": now} if apply else
                                             {"state": "skipped"}))
            if apply and all(r["told"] == "trust" for r in asked):
                self.ledger.set_meta(SENDER + asked[0]["sender"], "1", db)
        return "Putting that on Family now." if apply else mail_dates.LEFT_OFF

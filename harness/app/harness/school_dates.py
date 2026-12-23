"""Dates from the kids' school or a teacher go from his mail straight onto Family, with no tap (0.29.5).

His words, Dec 22, asked just that: "Yes, no tap". DOCS.md (Dates from your mail) has the whole rule: the model reads
whose it is from the whole email (mail_dates.SYSTEM), and code asks for the rest: a proven sender (proof) he trusts
(_trusted), a day and time the email writes out (stated), nothing like it already (_seen), and the caps. Anything
else keeps its card. States: NEW (just read), fam_ask (on a card), DONE's (being done, then done), fam_theirs
(edited or removed by someone) and fam_done (nothing more to do).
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

MAX_ITEMS, MAIL_CAP, DAY_CAP = 15, 10, 15      # read from one email, added from it, added in a day
FAR = timedelta(days=180)             # how near a date with no year must be
SENDER = "mail_school_sender:"        # + an address: "1" let through on its card, "ask" since he undid one
GROUP = "school:"                     # + a hash: one email from one sender
NEW = ("fam_new", "fam_moved", "fam_cancel")
DONE = {"fam_add": "fam_live", "fam_off": "fam_gone", "fam_undo": "undone"}
_WORKING = f"state IN {tuple(DONE)}"
_PASSED_ON = re.compile(r"(?i)^\s*(re|fwd?|aw)\s*:")
_QUOTED = re.compile(r"(?i)\bon .{4,120}? wrote:|\b(original|forwarded) message\b|"
                     r"\bfrom: .{3,120}? (sent|date|to|subject): ")
_REPEATS = re.compile(r"(?i)\b(every|each|daily|(mon|tues|wednes|thurs|fri)days|"
                      r"weekly(?! (news|update|note|e-?mail)))\b")
_ODD_TITLE = re.compile(r"\d[\d\s().-]{5,}\d|@|www\.")  # a phone number, an address
_WEAK = frozenset({"school", "class", "clas", "grade", "student", "kid"})
_MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
_MONTH = ("(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|"
          "nov(?:ember)?|dec(?:ember)?)\\b\\.?")
_WEEKDAY = r"(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\b"
_DATE = re.compile(rf"(?<![\w/:-])(?:({_WEEKDAY})\.?,? (?:the )?)?(?:{_MONTH} ?(\d{{1,2}})(?:st|nd|rd|th)?|"
                   rf"(\d{{1,2}})(?:st|nd|rd|th)? (?:of )?{_MONTH}(?! \d{{1,2}}\b)|(\d{{1,2}})/(\d{{1,2}}))(?!\d|:\d)"
                   r"(?:,? ?/?20(\d\d)\b|/(\d\d)\b)?(?!/\d)", re.I)
_TO = r"(?:-|\u2013|\u2014|to|through|thru|until|till)"
_HOUR = r"(?:(noon|midnight)\b|(\d{1,2})(?::(\d\d))?(?:\s*([ap])m\b)?)"
_CLOCK = re.compile(rf"(?<![\w:/.$#]){_HOUR}(?:\s*{_TO}\s*{_HOUR})?(?![\d:/])", re.I)
_END = re.compile(r"[.!?;]\s|\s[\u2022\u00b7|*]\s")                  # a sentence's or a list item's end
_EVENING = re.compile(r"(?i)\b(evening|night|tonight|dinner)\b")
_MOVED = re.compile(r"(?i)\b(moved|moving|changed|rescheduled|postponed|switched|pushed|shifted)\b")
# More days than one: "Dec 7-11", "Dec 7 and 8" after a day; "from", "Monday to", "week of" before one.
_MORE = re.compile(rf"\s*(?:{_TO}|and|&|,|or|/|\+)\s*(?:the\s+)?(\d{{1,2}})(?:st|nd|rd|th)?(?!\w|:\d)"
                   r"(?!\s*(?:grade|period))", re.I)
_BEFORE = re.compile(rf"(?:\b(?:from|between|through|thru|until|till|since|starting|beginning)(?: on)?(?: the)?|"
                     rf"(?:\b{_WEEKDAY}|\d)\s*{_TO})\s*$", re.I)
_JOIN = re.compile(rf"\s*(?:(?:,|at)?\s*{_CLOCK.pattern})?\s*{_TO}\s*", re.I)
# Shared mail: anyone, or any school or club, can write from these, so only an exact address there may be listed.
_SHARED = frozenset((
    "gmail.com googlemail.com google.com googlegroups.com groups.io icloud.com me.com mac.com aol.com ymail.com "
    "rocketmail.com mail.com proton.me protonmail.com pm.me fastmail.com hey.com zoho.com tutanota.com tuta.com "
    "yandex.com comcast.net xfinity.com verizon.net att.net sbcglobal.net bellsouth.net cox.net charter.net "
    "spectrum.net rr.com optonline.net earthlink.net frontier.com windstream.net centurylink.net juno.com "
    "onmicrosoft.com microsoft.com parentsquare.com classdojo.com remind.com schoology.com instructure.com "
    "canvaslms.com powerschool.com schoolmessenger.com infinitecampus.com infinitecampus.org blackboard.com "
    "blackbaud.com myschoolapp.com finalsite.com finalsitecms.com edlio.com edliotest.com apptegy.com thrillshare.com "
    "smore.com seesaw.me bloomz.com bloomz.net talkingpts.org peachjar.com konstella.com membershiptoolkit.com "
    "signupgenius.com signup.com jotform.com eventbrite.com evite.com paperlesspost.com teamsnap.com "
    "sportsengine.com mailchimp.com mailchimpapp.net mcsv.net mcdlv.net rsgsv.net constantcontact.com ccsend.com "
    "sendgrid.net sendgrid.com amazonses.com mailgun.org mailgun.net mandrillapp.com sparkpostmail.com hubspot.com "
    "hubspotemail.net substack.com beehiiv.com brevo.com sendinblue.com mailerlite.com campaignmonitor.com "
    "createsend.com flodesk.com salesforce.com zendesk.com freshdesk.com helpscout.net wixemails.com wix.com "
    "squarespace.com weebly.com wordpress.com").split())
_HEAD = {"added": "From school mail, now on Family", "moved": "Moved on Family, by a later school mail",
         "cancelled": "Off Family now, called off by a later school mail",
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


def _start(c, evening: bool) -> str:
    """When a time written in an email starts, as HH:MM, or "" if it doesn't say plainly. Without AM or PM it's what
    school hours leave: 8:00 to 11:59 is morning, 12:00 to 3:59 afternoon; any other hour could be either."""
    word, h, m, half, word2, h2, m2, half2 = c.groups()
    if word:
        return "12:00" if word.lower() == "noon" else "00:00"
    h, m = int(h), int(m or 0)
    if m > 59 or h > (12 if half else 23) or (half and not h):
        return ""
    if half:
        h = h % 12 + 12 * (half.lower() == "p")
    elif word2 or (half2 and 1 <= int(h2) <= 12):     # "11-1 PM" is from 11 AM: the last such hour before its end
        end = (720 if word2.lower() == "noon" else 1440) if word2 else (
            int(h2) % 12 * 60 + int(m2 or 0) + 720 * (half2.lower() == "p"))
        h = max((x for x in (h % 12, h % 12 + 12) if x * 60 + m < end), default=-1) if 1 <= h <= 12 else -1
    elif c[3] is None or (h < 13 and not 8 <= h <= 12 and not 1 <= h <= 3) or (evening and h < 13):
        return ""
    elif h <= 3:
        h += 12
    return f"{h:02d}:{m:02d}" if h >= 0 else ""


def _starts(text: str, near: int) -> set[str]:
    """The start of each time in a stretch of text at most 80 characters from its place `near`."""
    evening = bool(_EVENING.search(text))
    return {_start(c, evening) for c in _CLOCK.finditer(text) if min(abs(c.start() - near), abs(c.end() - near)) <= 80}


def _several(text: str, hits: list, i: int) -> bool:
    """Whether this written day is an end of a range, or one of a few days written together."""
    m, before = hits[i], text[hits[i - 1].end() if i else 0:hits[i].start()]
    after = text[m.end():hits[i + 1].start() if i + 1 < len(hits) else len(text)]
    if (more := _MORE.match(after)) and not (
            (c := _CLOCK.match(after, more.start(1))) and _start(c, False)):
        return True
    if re.search(r"(?i)\bweek of (?:the )?$", before):
        return True
    moved = _MOVED.search(_END.split(text[max(0, m.start() - 120):m.start()])[-1])
    joins = [g for g, there in ((before, i > 0), (after, i + 1 < len(hits))) if there and _JOIN.fullmatch(g)]
    if moved:                                          # "moved from Dec 10 to Dec 15" is one day, then another
        return any(re.search(r"(?i)([-\u2013\u2014]|thr\w+)\s*$", g) for g in joins)
    first = text[:hits[i - 1].start()] if i and before.strip().lower() == "and" else ""
    return bool(joins or _BEFORE.search(before) or re.search(r"(?i)\bbetween (?:the )?$", first))


def stated(text: str, day: date, at: str, today: date) -> bool:
    """Whether the email's own text writes out this one day, and this time as that day's own: a weekday beside it fits,
    a year beside it is that year (without one it's near), and it's no range and not "every" anything."""
    text = re.sub(r"(?i)\b([ap])\.\s?m\b\.?", r"\1m", text)            # "p.m." ends no sentence
    hits = [m for m in _DATE.finditer(text) if (m[2] or m[5]) != "may"]    # "you may 5"
    gaps = [text[a:b] for a, b in zip([0] + [m.end() for m in hits], [m.start() for m in hits] + [len(text)])]
    found = False
    for i, m in enumerate(hits):
        month = _MONTHS.index((m[2] or m[5]).lower()[:3]) + 1 if m[2] or m[5] else int(m[6])
        year = m[8] or m[9]
        if (month, int(m[3] or m[4] or m[7])) != (day.month, day.day) or (year and year != f"{day:%y}"):
            continue
        if (m[1] and m[1].lower()[:3] != f"{day:%a}".lower()) or _several(text, hits, i):
            return False
        left, right = _END.split(gaps[i])[-1], _END.split(gaps[i + 1])[0]
        if (not year and day - today > FAR) or _REPEATS.search(left[-60:] + " " + right[:60]):
            continue
        if not at:
            found = True
            continue
        # Its own time: with several days in one sentence, all their times follow them, or all come before.
        a = b = i
        while a and not _END.search(gaps[a]):
            a -= 1
        while b + 1 < len(hits) and not _END.search(gaps[b + 1]):
            b += 1
        lead, tail = _END.split(gaps[a])[-1], _END.split(gaps[b + 1])[0]
        first, last = _starts(lead, len(lead)), _starts(tail, 0)
        if a == b:
            own = first | last
        elif first and last:
            own = set()
        else:
            own = _starts(left, len(left)) if first else _starts(right, 0)
        found = found or at in own
    return found


def listed(option: str, sender: str) -> bool:
    """Whether his school_senders option names this address, or exactly its domain when that's a school's own."""
    domain = sender.rpartition("@")[2]
    return bool(sender) and any(e == sender or (e.removeprefix("@") == domain and own_domain(domain))
                                for e in entries(option))


def entries(option: str) -> list[str]:
    return [e for e in re.split(r"[\s,;]+", option.lower()) if e]


def own_domain(domain: str) -> bool:
    """Not a mail service or a sending platform that many share."""
    return bool(imip._DOMAIN.fullmatch(domain)) and not re.search(
        r"(^|\.)(yahoo|hotmail|outlook|live|msn|gmx|aol|yandex|zoho)\.[a-z]{2,3}(\.[a-z]{2})?$", domain) and not any(
        domain == x or domain.endswith("." + x) for x in _SHARED)


def shown(m, what: str, day: date, at: str, today: date) -> bool:
    """Everything the email itself must show."""
    return bool(m.proven and m.proven == mail_dates.sender_of(m.sender) and not _PASSED_ON.match(m.subject)
                and not _QUOTED.search(m.text) and not _ODD_TITLE.search(what) and stated(m.text, day, at, today))


def _batch(row: dict) -> str:
    """One email from one sender: a Message-ID is the sender's to write, so another's email can carry it too."""
    return GROUP + hashlib.sha256(f"{row['message_id']}|{row['sender']}".encode()).hexdigest()[:16]


def _day(d: str) -> str:
    return f"{date.fromisoformat(d):%a %b} {date.fromisoformat(d).day}"


def _title(row: dict) -> str:
    return f"{mail_dates.PREFIX[row['kind']]}: {row['what']}"


class SchoolDates:
    def __init__(self, md):
        self.md, self.ledger = md, md.ledger      # mail_dates.MailDates
        self.tried: dict[str, datetime] = {}      # each row's last try
        self.unused = 0                           # school_senders entries that can't count, last said in the log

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
        """An address he let through on its school card, or on his school_senders list; not since he undid one of its.
        Nothing else counts: a tap on another Family card (a coach's) says nothing about school."""
        option = self._option("school_senders")
        option = option if isinstance(option, str) else ""
        unused = sum(1 for e in entries(option) if not (
            imip._ADDRESS.fullmatch(e) if "@" in e[1:] else own_domain(e.removeprefix("@"))))
        if unused != self.unused:
            self.unused = unused
            if unused:                                 # how many, never which
                log.warning("school_senders: %d not used: list a school's own domain, or an exact address", unused)
        mark = self.ledger.get_meta(SENDER + sender)
        return mark == "1" or (mark is None and listed(option, sender))

    def _rows(self, where: str, *args) -> list[dict]:
        return [dict(r) for r in self.ledger.db.execute(f"SELECT * FROM mail_dates WHERE {where} ORDER BY day, rowid",
                                                        args)]

    def _set(self, key: str, db=None, **cols) -> None:
        if db is None:
            with self.ledger.tx() as db:
                return self._set(key, db, **cols)
        db.execute(f"UPDATE mail_dates SET {', '.join(c + '=?' for c in cols)} WHERE key=?", (*cols.values(), key))

    def keep(self, key: str, f, db) -> None:
        """A date just read that may go on by itself. `shown` keeps the day a move was on."""
        if self.option_on() and self.md.family_on():
            db.execute("UPDATE mail_dates SET state=?, shown=? WHERE key=? AND state='found'",
                       ("fam_cancel" if f.cancelled else "fam_moved" if f.moved else "fam_new", f.was * f.moved, key))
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
        now, rows, close, mail = self.ledger.now(), [], [], None
        for row in self._rows(f"state IN {NEW}"):
            if row["day"] < self.today:
                self._set(row["key"], state="skipped")
            elif row["state"] != "fam_new":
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
        if go:
            ask, batch = close, mail + "n"
            why = "One by that name is there already at another time. Apply puts this on Family too"
        else:
            ask, batch = sorted(rows + close, key=lambda r: r["day"]), mail
            why = "That's more than I add without asking. Apply puts it on Family" if trusted else (
                ("You undid one from this address, so it asks first" if self.ledger.get_meta(SENDER + sender) else
                 "This address is new here") + ". Apply puts it on Family, and later school dates from this exact "
                "address go straight on, with a line to you each time")
        with self.ledger.tx() as db:
            for row in rows if go else []:
                self._set(row["key"], db, state="fam_add", batch=mail, told_batch=mail, told="school_added",
                          wrote_at=iso(now))
            for row in ask:
                self._set(row["key"], db, state="fam_ask", batch=batch, told_batch=batch, told="", wrote_at="")
            if ask:
                self.md._post_card({"key": batch}, "<b>From school mail, for the Family calendar?</b>\n"
                                   + "\n".join(map(self._line, ask)) + f"\nSent from: {render.escape(sender)}\n{why}. "
                                   "Leave it puts it on no calendar.",
                                   (("Apply", "mail_dates_family"), ("Leave it", "mail_dates_skip")), db)

    def _there(self, row: dict) -> tuple[str | None, list]:
        """Whether this very date is on his calendars: "there"; "close", one by that name but at another time or with
        another number (two children's conferences), so never passed over unsaid; "" or None (unread). And the day."""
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
            return out if out != "" else "unclear"
        out = "clear"
        # And what his mail gave before, even if undone, left off, or taken off by hand.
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
        """A move or cancellation from an address he trusts, of the one event written here from its mail with exactly
        that name, day and time, is done. Short of that, one card asks which of the events written here it means."""
        mine, words = self._names(row["what"]), mail_dates._words(row["what"])
        day = row["shown"] if moved else row["day"]
        same = [r for r in self._rows("sender=? AND day>=? AND rowid<(SELECT rowid FROM mail_dates WHERE key=?) AND "
                                      f"(state IN ('fam_new','fam_ask','fam_live','family') OR {_WORKING})",
                                      row["sender"], self.today, row["key"])
                if self._names(r["what"]) & mine and day in ("", r["day"])]
        if any(r["state"] == "fam_new" or r["state"] in DONE for r in same):
            return                                     # next tick
        live = [r for r in same if r["state"] == "fam_live"]
        exact = [r for r in live if mail_dates._words(r["what"]) == words
                 and (moved or row["at"] in (None, "", r["at"]))]
        what = render.escape(row["what"])
        with self.ledger.tx() as db:
            if len(exact) == 1 and self._trusted(row["sender"]):
                self._swap(row, exact[0], moved, db)
            elif live:
                self._set(row["key"], db, state="fam_ask", told="")
                key, some = f"{GROUP}{'m' if moved else 'c'}:{row['key']}:", (exact or live)[:3]
                said = (f"moves {what} to" if moved else f"calls off {what},") + " " + _day(row["day"])
                verb, one = ("Move", "Move it") if moved else ("Take off", "Take it off")
                self.md._post_card(
                    {"key": key}, f"<b>A school mail {said}{mail_dates._clock(row['at'] or '')}.</b>\n"
                    "On Family from its mail:\n" + "\n".join(map(self._line, some)) + "\nSent from: "
                    f"{render.escape(row['sender'])}\nIs it {'one of these' if len(some) > 1 else 'that one'}? "
                    "Leave it changes nothing.",
                    [(f"{verb}: {r['what']}{mail_dates._clock(r['at'] or '')}"[:80] if len(some) > 1 else one,
                      "mail_dates_family", key + r["key"]) for r in some] + [("Leave it", "mail_dates_skip")], db)
            else:
                self._set(row["key"], db, state="found" if moved else "fam_done", shown="")
                if same and not moved:
                    self._say(f"A school mail calls off {what}, {_day(row['day'])}. I left Family as it is.", db)

    def _swap(self, row: dict, old: dict, moved: bool, db) -> None:
        """The old day comes off, and a move's new day goes on once it's off (_work)."""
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

    def _work(self, row: dict) -> None:
        key, state, now = row["key"], row["state"], self.ledger.now()
        # Half of a move goes on after the other half is off, or not at all.
        other = self._rows("key=?", row["shown"])[0]["state"] if state == "fam_add" and row["shown"] else ""
        if other in DONE or now - self.tried.get(key, now - timedelta(days=1)) < timedelta(minutes=1):
            return
        if other == "fam_theirs" or (state == "fam_add" and row["day"] < self.today):
            self._set(key, state="fam_done", told="")
            return
        self.tried[key] = now
        got = self._step(row)
        if got == "unsure" and now - datetime.fromisoformat(row["wrote_at"]) < mail_dates.RETRY_FOR:
            return
        after = {"done": DONE[state], "there": "known"}.get(got, "fam_live" if state == "fam_add" else "fam_theirs")
        self._set(key, state=after, told=row["told"] if got == "done" else "school_" + got if got in _HEAD else "")

    def _step(self, row: dict) -> str:
        """The event put on or taken off, read before and after: "done", "there" (already), "theirs" (edited), "removed"
        (by someone: nothing to say) or "unsure"."""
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
                seen, _ = self._there(row)             # "close" was his to say, or his own second child's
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

    def _tell(self) -> None:
        """One message for each email, once all its dates are settled; at night only for the next day."""
        late = self.local.hour >= 22
        next_day = (self.local + timedelta(days=late)).date().isoformat()
        for batch in {r["told_batch"]: 1 for r in self._rows("told LIKE 'school_%' AND state<>'fam_ask'")}:
            rows = self._rows("told_batch=?", batch)
            if any(r["state"] in DONE for r in rows) or (
                    (late or self.local.hour < 7) and min(r["day"] for r in rows) > next_day):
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
        """Undo (what the email added comes off, what it moved or took off goes back), Apply or Leave it."""
        now, settled = iso(self.ledger.now()), "That one's already settled."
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
                self.ledger.set_meta(SENDER + gone[0]["sender"], "ask", db)
                return ("Undoing that on Family now. School dates from "
                        f"{render.escape(gone[0]['sender'])} ask you first again.")
            apply = kind == "mail_dates_family"
            if batch.count(":") == 3:                  # a move or cancellation he was asked about (_change)
                _, what, key, old = batch.split(":")
                rows = self._rows("key=? AND state='fam_ask'", key)
                olds = self._rows("key=? AND state='fam_live'", old)
                if not rows or (apply and not olds):
                    return settled
                if not apply:
                    self._set(key, db, state="fam_done", shown="")
                    return "Left Family as it is."
                self._swap(rows[0], olds[0], what == "m", db)
                return "Changing that on Family now."
            asked = self._rows("told_batch=? AND state='fam_ask'", batch)
            if not asked:
                return settled
            for row in asked:
                self._set(row["key"], db, **({"state": "fam_add", "told": "school_added", "wrote_at": now} if apply else
                                             {"state": "skipped"}))
            if apply and not self._trusted(asked[0]["sender"]):
                self.ledger.set_meta(SENDER + asked[0]["sender"], "1", db)
        return "Putting that on Family now." if apply else mail_dates.LEFT_OFF

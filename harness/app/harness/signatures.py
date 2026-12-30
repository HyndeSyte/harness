"""The lines a school's sender always has under a signature, so that they stop making its dates cards (0.29.18).

What always holds:
1. Nothing under a signature is ever sent, known or not: mail_gate.own cuts it off first, and this only clears `m.cut`.
2. Only a line in the shape of a signature is ever learned (shaped): each of its words is accounted for as a part of one. One
   that isn't makes a card however often it came, and so does a line of symbols. A line is quiet only when the same line, its spaces and case evened out, stood under a signature in an email sent earlier,
   with other words, that Gmail proves is from the same address, listed in school_senders. Each line needs that. Any new one
   is a card. Where a line stands doesn't count: only what stood under a signature is learned, never the body's words.
3. No email teaches itself. The earliest email a line came in is kept with it, by when it was sent and a hash of its words, so
   reading that one again, or a second copy of it, finds nothing earlier.
4. Used first, learned after, and saved with the mark that says the email is done, in one transaction (mail_dates._collect).
   Saved before, a retry would find its own lines. Saved apart, a crash between could leave an email half taught. An email that
   failed isn't learned from, nor one that asks or stays for another reason too, like a quote, a legal notice, a day down
   there, or a private word or a child's name, in it or down there. What the readers made of its dates doesn't count.
5. Only salted hashes are kept, on the Pi, for KEEP after the day a line last came was sent, and for so many senders and lines.
   What is too old is gone from the database at the next read. The salt is kept beside them, so they hide the words from a
   reader, not from someone with the whole file who guesses a line.
6. Whatever isn't just as `text` writes it is an empty memory, saved and logged as one: more cards, never a quiet line. That is
   for damage. Someone who can write to the database can write a good one, or the calendar: nothing here stops them.
"""
from __future__ import annotations

import hmac
import json
import logging
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from email.utils import parseaddr

META = "mail_signatures"
KEEP = timedelta(days=180)             # longer than a summer
MAX_SENDERS, MAX_LINES = 40, 40        # the ones that came last stay
log = logging.getLogger("harness")

# A whole part of a signature: a phone, a mail address, a site with no page (a page's name can say anything), a room, a grade.
_PART = re.compile(
    r"(?i)(?<![\w.@/+(-])(?:(?:\+?1[ .-]?)?(?:\(\d{3}\) ?|\d{3}[ .-])?\d{3}[ .-]\d{4}(?:,? ?(?:x|ext\.?) ?\d{1,5})?|"
    r"(?:ext\.? ?|x)\d{1,5}|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|"
    r"(?:https?://|www\.)[\w-]+(?:\.[\w-]+)+/?|[\w-]+(?:\.[\w-]+)*\.(?:org|com|net|edu|gov)/?|"
    r"(?:room|rm\.?|classroom|suite|building|bldg\.?|portable)[ :#]*(?:(?:[a-z]-?)?\d{1,4}[a-z]?|(?-i:[A-WYZ]))|"
    r"(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth)[ -]grade|k-\d{1,2}|"
    r"(?:grades?|class) (?:k|\d{1,2}[a-z]?)(?: ?[-\u2013&] ?\d{1,2})?)(?!\.?[\w@/-])")
_BETWEEN = re.compile(r"\s*(?:[,|/;\u2022\u00b7]|(?<!\S)(?:[-\u2013\u2014]|at|of)(?!\S))\s*")
# The words of a title, a class or a label. None of them can say that something is off.
_WORDS = frozenset(
    "ms mrs mr mx dr miss coach teacher teachers principal director coordinator secretary librarian manager superintendent assistant "
    "associate vice aide specialist administrator president dean head lead instructor registrar conductor advisor educator "
    "art arts music band choir orchestra drama theater dance math mathematics reading writing english language science social "
    "studies history spanish french physical education pe stem library media technology computer ela esl grade kindergarten pre-k "
    "elementary middle high school preschool office front main department class classroom team pta pto and & the "
    "phone tel telephone cell mobile fax direct email e-mail web website room med edd phd ma ba nbct".split())
_WORD = re.compile(r"\(?([\w.&'\u2019-]+?)\)?[.:]?")
_CAP = r"[A-Z\u00c0-\u00de][^\W\d_]*(?:['\u2019-][^\W\d_]+)*\.?"
_TITLED = re.compile(rf"(?:Ms|Mrs|Mr|Mx|Dr)\.? (?:[A-Z]\. ?)?{_CAP}")
_SCHOOL = re.compile(rf"(?:{_CAP} ){{1,3}}(?i:(?:elementary|primary|middle|junior|senior|high|public|charter|school) ){{0,3}}"
                     r"(?i:schools?|elementary|academy|preschool|pta|pto|district)")
# For the two places above where any name fits, and a sender's own name.
_NEVER = re.compile(r"(?i)\b(?:no|not|never|off|out|over|clos\w*|shut|early|late|half|day|dismiss\w*|skip\w*|instead|change[ds]?|"
                    r"virtual|remote)\b|n['\u2019]t\b")


def _even(text: str) -> str:
    return " ".join(text.split()).casefold()


def shaped(lines: list[str], sender: str) -> bool:
    """Whether each line is only parts of a signature. A name is one after "Ms." or the like, a school's, or made of the words
    in the name the email came from: with nothing to go by, "Dana Lane" looks just like "Rehearsal Scrubbed"."""
    own = {x.casefold() for x in re.findall(r"[^\W\d_]+", parseaddr(sender)[0])}

    def part(text: str) -> bool:
        words = [_WORD.fullmatch(x) for x in text.split()]
        return bool(_TITLED.fullmatch(text) or _SCHOOL.fullmatch(text)) or all(
            w and (w[1].casefold().replace(".", "") in _WORDS | own or re.fullmatch(r"[A-WYZ][.:]", w[0])) for w in words)
    return all(re.search(r"\w", x) and not _NEVER.search(x) and all(map(part, _BETWEEN.split(_PART.sub(" , ", x).strip())))
               for x in lines)


def _hex(text, size: int) -> str:
    if not re.fullmatch(rf"[0-9a-f]{{{size}}}", text):
        raise ValueError("hash")
    return text


class Signatures:
    """What was kept, for one read of his mail: {sender: {line: [when its earliest email was sent, that email, last seen]}}."""

    def __init__(self, kept: str | None, today: date):
        self.today, self.changed = today, False        # changed: there is something to save
        self.end = int(datetime(today.year, today.month, today.day, tzinfo=timezone.utc).timestamp()) + 2 * 86400
        try:
            got = json.loads(kept or "")
            self.salt, self.senders = bytes.fromhex(_hex(got["salt"], 32)), got["senders"]
            if self.text() != kept:
                raise ValueError("not as written")
            for who, lines in self.senders.items():
                _hex(who, 24)
                for x, (at, mail, day) in lines.items():
                    if not (_hex(x, 24) and _hex(mail, 24) and type(at) is int and 0 < at < self.end
                            and date.fromisoformat(day).isoformat() == day):
                        raise ValueError("line")
            self.senders = {who: had for who, lines in self.senders.items() if (had := {
                x: v for x, v in lines.items() if self._fresh(date.fromisoformat(v[2]))})}
            self.changed = self.text() != kept
        except Exception:                      # noqa: BLE001 - lost or damaged
            self.salt, self.senders, self.changed = secrets.token_bytes(16), {}, bool(kept)
            if kept:
                log.warning("what was kept of email signatures couldn't be read: it starts again, empty")

    def _fresh(self, day: date) -> bool:
        return timedelta(0) <= self.today - day <= KEEP

    def _mark(self, *parts: str) -> str:
        return hmac.new(self.salt, "\n".join(parts).encode("utf-8", "backslashreplace"), "sha256").hexdigest()[:24]

    def _email(self, m) -> list:
        return [int(m.sent.timestamp()), self._mark("mail", _even(m.lines))]

    def _lines(self, m) -> list[str]:
        return [self._mark("line", m.proven, x) for x in dict.fromkeys(map(_even, m.under))]

    def knows(self, m) -> bool:
        """Whether every line under this one's signature came in an earlier, different email from its sender."""
        had, (sent, mail) = self.senders.get(self._mark("from", m.proven), {}), self._email(m)
        return bool(m.under) and all(x in had and had[x][0] < sent and had[x][1] != mail for x in self._lines(m))

    def learn(self, m) -> None:
        """Once the email is done with. The caller has checked who sent it."""
        who, mail, day = self._mark("from", m.proven), self._email(m), min(m.sent.date(), self.today)
        if not m.under or mail[0] >= self.end or not self._fresh(day):       # a time that can't be, or is too old to keep
            return
        had = self.senders.pop(who, {})
        for x in self._lines(m):
            old = had.pop(x, [*mail, ""])      # two sent in one second: either will do, since only a later one is quiet
            had[x] = [*min(mail, old[:2]), max(old[2], day.isoformat())]
        self.senders[who] = dict(list(had.items())[-MAX_LINES:])
        self.senders = dict(list(self.senders.items())[-MAX_SENDERS:])
        self.changed = True

    def text(self) -> str:
        return json.dumps({"salt": self.salt.hex(), "senders": self.senders})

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
GROUP = "school:"                     # + a hash: one email from one sender
NEW = ("fam_new", "fam_moved", "fam_cancel")
DONE = {"fam_add": "fam_live", "fam_undo": "undone"}
_WORKING = f"state IN {tuple(DONE)}"
_ASK = (("Apply", "mail_dates_family"), ("Leave it", "mail_dates_skip"))
_PASSED_ON = re.compile(r"(?i)^\s*(re|fwd?|aw)\s*:")
_QUOTED = re.compile(r"(?i)\bon .{4,120}? wrote:|\b(original|forwarded) message\b|"
                     r"\bfrom: .{3,120}? (sent|date|to|subject): |_{10,} from: ")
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
_OPEN = re.compile(r"(?i)\b(?:from|since|as of|starting|beginning|after|before|eve of|prior to|following|around|about|not|now|(?:moved|changed|"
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
         "day": "From school mail, now on Family for the whole day, as its time wasn't clear",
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


def _accounted(part: str, day: date, what: str, others, loose: bool = False) -> bool:
    """Whether each day here is `day`, or one of the `others` read from the email, named without this one. A
    weekday, month or number left over, or a range or count, is nobody's. `loose`: its own are fine."""
    names, days = mail_dates._names, [day] * loose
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
    said = {w.lower()[:3] for w in re.findall(rf"(?i)\b{_WEEKDAY}|\b(?!holi|birth)\w+(?=days\b)", part) + re.findall(
        rf"(?i)\b{_MONTH}", rest)}
    spans = _SPAN.search(re.sub(r"\w+days\b", " ", part) if loose else part) or not loose and _WEEK.search(part)
    return said <= {"may", *(f"{d:{f}}".lower() for d in days for f in ("%a", "%b"))} and not (
        spans or any(hits or n[1] or n[2] for n in _NUMBER.finditer(rest)))


def stated(text: str, day: date, at: str, today: date, what: str = "", others=(), subject: str = "") -> bool:
    """Whether the email writes this day (with no year it's near) only on lines of one list of three or more dated lines,
    with no other day, every day up to the lines next to it and where it's named accounted for, and on exactly one
    line with its words and its time (or, on a line with no time, none)."""
    parts = [(" ".join(_undotted(subject).split()), None)] * bool(subject) + _parts(text)
    dated, names, hits = [i for i, (p, _) in enumerate(parts) if _DATE.search(p)], mail_dates._names, []
    if doubt(subject, text, what, day):
        return False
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
    return hits == [True]


def listed(option, sender: str) -> tuple[bool, int]:
    """Whether school_senders names this address, or exactly its domain; and how many entries can't count."""
    entries = [e.removeprefix("@") for e in re.split(r"[\s,;]+", str(option or "").lower()) if e]
    fit = [e for e in entries if imip._ADDRESS.fullmatch(e) or imip._DOMAIN.fullmatch(e) and not shared("@" + e)]
    return bool(sender) and (sender in fit or sender.rpartition("@")[2] in fit), len(entries) - len(fit)


def shown(m, what: str, day: date, at: str, today: date, others) -> bool | str:
    """Everything the email itself must show; "day" when only its day is (plain)."""
    args = m.lines, day, at, today, what, others, m.subject
    return bool(m.proven and m.proven == mail_dates.sender_of(m.sender) and not _PASSED_ON.match(m.subject)
                and not m.cut and not _QUOTED.search(" ".join(m.lines.split())) and not _ODD_TITLE.search(what)) and (
        stated(*args) or plain(*args))


_GOES_ON = re.compile(r"(?i)(?:it|they|this|that|these|those|only|instead|(?:the |its |our )?new (?:date|day|time))\b")
_TAKEN_BACK = re.compile(r"(?i)\b(?:ignore|disregard|accident\w*|mistake\w*|error|wrong\w*|correct\w*|apolog\w+|oops|not true|"
                         r"(?:back|still|go(?:es)?|is|are) on|after all|ahead|as planned)\b(?! (?:\w+day|\w+\.? \d))")


def _sentences(text: str) -> list[str]:
    """Each sentence, with a stop, or list line, without."""
    lines = [" ".join(line.split()) for line in _undotted(text).splitlines()]
    return [p for s in lines for p in re.split("(?<=[.!?]) ", s + "." * bool(re.search("[.!?] .*[^.!?]$", s)))]


def _on(m, day: str) -> bool:
    """A date as written is this day, its weekday too."""
    day = date.fromisoformat(day)
    return _is(m, day) and (not m[1] or m[1].lower()[:3] == f"{day:%a}".lower())


# Any sign in a mail of a date off, moved, corrected or open. The net under the reading: wide on purpose.
_DOUBT = re.compile(
    r"(?i)\b(?:update:|(?:canc|postpon|reschedul|replac|revis|suspend|tentative|provisional)\w*|(?:moved?|moving|changed|"
    r"chang\w+ (?:of |the |in )?(?:date|day|time|plan)|(?:date|day|time|plan|schedule)s? (?:\w+ )?chang\w+|switched|pushed|shifted|bumped|instead|off|on hold|axed|nixed|scrapped|shelved|deferred|withdrawn|abandoned|"
    r"delay(?:ed|s)?|typo|tb[adc]|pending|unconfirmed|in doubt|should read|"
    r"to be (?:decided|determined|confirmed|announced)|weather (?:allowing|permitting))\b)")
# The same in other words, and signs that a part is someone else's words or an old mail's.
_DOUBT_TOO = re.compile(
    r"(?i)\b(?:push(?:ing|es)?|swap\w*|scratch\w*|pull\w* the plug|double[- ]booked|up in the air|waiting (?:on|for|to)|"
    r"(?:new|another|different|other) (?:day|date|night|evening|time|week)s?|decided|week (?:after|later)|green light|"
    r"when (?:the|we|they|our|it)|nobody|nothing|against|sick|flu|last year\w*|wrote|forward(?:ed|ing)|"
    r"pass(?:ed|ing)? (?:(?:this|it|that) )?(?:along|on)|(?:note|message|e-?mail|letter|flyer) (?:\w+ ){0,2}below|"
    r"cut|mix(?:ed)?[- ]?up|(?:have|got) a date|a date for|to follow|follows|following (?:day|night|"
    r"evening|week)|forward by|(?:day|night|week|month)s? (?:earlier|late|early|sooner)|than we|flood\w*|shut|without (?:heat|power|water)|"
    r"writes|sent out|on behalf of|fyi from|sharing this|copied|repost\w*|original (?:\w+ )?(?:message|note|announcement|date)|"
    r"the (\d{1,2})(?:st|nd|rd|th)(?! (?:grade|annual|floor|street)|:))\b|\b(?:from|sent):(?!\S)")
_NOT_OFF = (r"(?i)\b(?:days?|time|(?:drop|kick|pick)\w*(?: \w+)?|\d+%?)[ -]off\b|"
            r"\boff[ -](?:campus|site|to|of|from|limits)\b|\b(?:(?:make|test|quiz|homework) corrections|(?:is|are) on (?!hold))\b")


# A condition, a "not" or a "might" leaves something open in any sentence; _UNSURE does in a sentence on the event.
_OPEN_WORD = re.compile(
    r"(?i)\b(?:if|unless|whether|until|till|once|in case|in the event|(?:so|as) long as|assuming|provided|barring|contingent|depend\w*|"
    r"subject to|no|not|never|nor|none|neither|cannot|(?<!in )may(?!\W{0,2}\d)|might|could|would|should|maybe|perhaps|probably|possibly|"
    r"likely|uncertain|unclear|undecided|unable|hopefully|hop(?:e|es|ing)(?! you(?:['\u2019]ll| will| can) (?:join|come|attend|drop by|be there)\b)|"
    r"(?:rain|snow)[- ]?(?:date|plan)s?|rain day|make[- ]?up|fingers crossed|stay tuned|except|unfortunately|sadly|regret\w*)\b|n['\u2019]t\b")
_ITS_KIND = re.compile(r"(?i)\b(?:event|show|performance|celebration|evening)\b")
# The few clauses with such a word that say nothing of a date. The whole clause has to be one of these, with no word more.
_TELL = r"(?:let (?:me|us) know|tell (?:me|us)|(?:e-?mail|call|contact|ask) (?:me|us|the (?:school )?office)|sign up|rsvp|register)"
_QUESTIONS = r"you have (?:any )?(?:questions|concerns|questions or concerns)"
_HARMLESS = re.compile(
    rf"(?i)[\W_]*(?:(?:please )?{_TELL} if {_QUESTIONS}|(?:if {_QUESTIONS}|should you have (?:any )?questions),? (?:please )?{_TELL}|"
    rf"if you(?: plan to| would like to| want to| can) (?:come|attend|join us|help),? please {_TELL}|"
    rf"(?:please )?{_TELL} if you (?:haven['\u2019]t|have not)(?: already| yet)?(?: done so)?(?: already| yet)?|"
    r"(?:(?:i|we) )?(?:can['\u2019]t|cannot) wait(?: to see you(?: all)?(?: there| then)?)?|"
    r"(?:please )?(?:don['\u2019]t|do not) be late|not to be missed|"
    r"(?:(?:i|we) )?hope to see you(?: all)?(?: there| then| soon)?|"
    r"(?:bring )?no (?:homework|snacks?) ?(?:that night|tonight)?|you may bring a (?:friend|guest|snack))[\W_]*")
_NO_SCHOOL = re.compile(r"(?i)[\W_]*no (?:school|classes)(?: on)?(?: for (?:all )?students)?[\W_]*")


def doubt(subject: str, text: str, what: str = "", day: date | None = None) -> bool:
    """The one test of the whole mail, subject included: whether anything says a date is off, moved or corrected, or leaves
    anything open, whichever event it is on. A clause is judged whole: it has no such word, or it is all harmless."""
    names, mail = mail_dates._names, re.sub(_NOT_OFF, " ", " ".join(f"{subject} . {text}".split()))
    if _DOUBT.search(mail) or _TAKEN_BACK.search(mail) or any(
            not (day and m[1] and int(m[1]) == day.day) for m in _DOUBT_TOO.finditer(f"{subject}\n{text}")):
        return True
    on_it, weekday = False, re.compile(rf"(?i)\b{_WEEKDAY}")
    for i, s in enumerate(filter(None, [subject or "-", *_sentences(_WRAPPED.sub(" ", _NO_WORD.sub("", text)))])):
        dates = [*_DATE.finditer(s)]
        its_day = day and (re.search(rf"(?i)\b{day:%a}", s) or any(_is(m, day) for m in dates))
        on_it = bool(not i or names(what) & names(s) or _ITS_KIND.search(s) or its_day
                     or on_it and re.match(r"(?i)(?:it|this|that|they|these|there)\b", s))
        elsewhere = what[:3].lower() == "no " or not its_day and (dates or weekday.search(s))
        for part in re.split(r" [-\u2013\u2014] |[;:] ?", _DATE.sub(" ", s)):
            if _HARMLESS.fullmatch(part) or elsewhere and _NO_SCHOOL.fullmatch(weekday.sub(" ", part)):
                continue
            if _OPEN_WORD.search(part) or on_it and _UNSURE.search(part):
                return True
    return False


_SET_APART = re.compile(rb"(?i)<(?:s|strike|del|blockquote)\b|line-through|gmail_quote|divRplyFwdMsg|yahoo_quoted|moz-cite|"
                        rb"type=[\"']?cite")
_SIGNED = re.compile(r"(?i)(?:gmail_signature|id=[\"']?signature)(?s:.*)|(?m:^--[ \t]*\r?$)(?s:.*)")
# A mail with one of these isn't sent to the model just for who it's from.
_PRIVATE = re.compile(r"(?i)\b(?:nurse|iep|504|grades|report cards?|conduct|behaviou?r|disciplin\w*|evaluat\w+|assessments?|"
                      r"health|medic\w+|allerg\w+|ill|illness|sick|fever|injur\w+|hospital|doctor|diagnos\w+|therap\w+|"
                      r"special education|suspen\w+|detention|bull(?:y|ied|ying)|incident|counsel\w*|confidential|private)\b")


def set_apart(raw: bytes) -> bool:
    """Whether anything in it is struck through, quoted, or another mail passed on, or its signature has a date. All that is
    lost when it is read as text (text_of), so the mail asks."""
    for p in (imip._read(raw) or ()) and imip._read(raw).walk():
        if p.get_content_type() == "message/rfc822":
            return True
        body = (p.get_payload(decode=True) or b"") if p.get_content_maintype() == "text" else b""
        words = body.decode("utf-8", "replace")
        signed = _SIGNED.search(words)
        if _SET_APART.search(body) or re.search(r"(?m)^[ \t]*>", words) and p.get_content_type() == "text/plain" or signed and \
                _DATE.search(" ".join(re.sub("<[^>]*>", " ", signed[0]).split())):
            return True
    return False


_UNSURE = re.compile(r"(?i)\b(?:or|rain|confirm\w*|was|were|but|originally|previously|think|expect\w*|plan\w*|aim\w*|now|"
                     r"clos(?:ed|es|ing|ure)|skip\w*|without|earlier|later|sooner|before|after)\b|\?")
_NO_WORD = re.compile(r"<?https?://[^\s>]+>?(?:[ \t]*\n)?|(?<=\S)\*+|\*+(?=\S)|"
                      r"(?<=\b[A-Z][a-z])\.(?= )|(?<=\b[A-Z][a-z]{2})\.(?= )")
_WRAPPED = re.compile(r"(?<=\S)[ \t]*\n[ \t]+(?![-*\u2022]\s|\d{1,2}[.)]\s)(?=\S)")
_HALF = re.compile(r"(?i)(?<![\w:/.$#])(\d{1,2})(?= ?(?:[-\u2013]|to) ?\d{1,2}(?::\d\d)? ?[ap]m\b)")


def plain(text: str, day: date, at: str, today: date, what: str, others=(), subject: str = "") -> str:
    """A date that exactly one sentence pins (DOCS.md has the rule): "time", or "day" when its time isn't in it."""
    names, hits = mail_dates._names, []
    mine = names(what)
    if not mine or doubt(subject, text, what, day):
        return ""
    text = _HALF.sub(r"\1:00", _WRAPPED.sub(" ", _NO_WORD.sub("", text)))
    parts = [" ".join(_undotted(subject).split()), "", *_sentences(text)]

    def rest(p):
        return " ".join(w for w in _DATE.sub(" ", p).split() if not names(w) & mine)

    def on(a, b):
        return a[-1:] not in ".!?" and not re.match(r"[-*\u2022] ", b)
    for i, p in enumerate(parts):
        dates = list(_DATE.finditer(p))
        own = [m for m in dates if _is(m, day)]
        if not mine <= names(p):
            continue
        if len(own) < len(dates) or re.search(r"(?i)\bnow\b", rest(p)):
            return ""
        if not own or not i:
            if not _accounted(p, day, what, others, True) or re.search("(?i)" + _SPANS, rest(p)):
                return ""
            continue
        lead = parts[i - 1] if on(parts[i - 1], p) else ""
        told = rest(f"{lead} {p}")
        if len(dates) > 1 or not own[0][1] or not _on(own[0], str(day)) or not _accounted(
                lead, day, what, others, True) or not _accounted(
                f"{what}: " + re.sub(r"(?i)\b(?:this|next) week\b", " ", p), day, what, ()) or _OPEN.search(
                p[:own[0].start()]) or _LEADS.search(p) or re.search("(?i)" + _SPANS, told) or _UNSURE.search(
                f"{what}: {told} " + next((q for q in reversed(parts[:i]) if q[-1:] == ":"), "")):
            return ""
        if any(isinstance(x, dict) and str(x.get("date")) != str(day) and (o := names(str(x.get("what"))) - mine)
               and o <= names(p) for x in others):
            return ""
        for k, q in enumerate(parts[i + 1:]):
            if not q:
                if _GOES_ON.match(next(filter(None, parts[i + 2 + k:]), "")):
                    continue
                break
            refers = q[:1].islower() or _GOES_ON.match(q) or mine <= names(q)
            when = re.search(rf"(?i)\b(?:{_WEEKDAY}|(?:time|date)\b)", q) or _CLOCK.search(q) or not k and on(p, q)
            loose = not refers and len(q.split()) > 4
            if not _accounted(q, day, what, others, loose) or (refers or when) and _UNSURE.search(q):
                return ""
            if _DATE.search(q):
                break
        times = _times(p)
        if "?" in times or times and at != min(times) or day - today > FAR and not (own[0][8] or own[0][9]):
            return ""
        hits.append("time" if times or not at else "day")
    return hits[0] if len(hits) == 1 else ""


def _batch(row: dict) -> str:
    """One email from one sender."""
    return GROUP + hashlib.sha256(f"{row['message_id']}|{row['sender']}".encode()).hexdigest()[:16]


def _days(days: list[str], row: dict) -> str:
    """The days, the nearest three when there are more, as with a thing that is on every week."""
    near = sorted(sorted(days, key=lambda d: abs(date.fromisoformat(d) - date.fromisoformat(row["day"])))[:3])
    return ", ".join(map(_day, near)) + " and other days" * (len(days) > 3)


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

    def lists(self, m) -> bool:
        """From an address he listed, itself and not just its domain, with no private subject: see reads."""
        sender = mail_dates.sender_of(m.sender)
        return bool(sender and self.option_on() and not _PRIVATE.search(m.subject) and sender in re.split(
            r"[\s,;]+", str(self._option("school_senders") or "").lower()))

    def reads(self, m, fetch) -> bool:
        """Its mail goes to the model whatever the subject says, once `fetch` has read it here and it is proven to be from
        that address, with no private word in it."""
        return not _PRIVATE.search(f"{fetch(m)} {m.lines}") and m.proven == mail_dates.sender_of(m.sender)

    def _trusted(self, sender: str) -> bool:
        """Listed in school_senders: only that lets a school's dates go on with no tap (round 2: never a tap)."""
        option = self._option("school_senders")
        ok, unused = listed(option, sender)
        if unused and option != self.warned:  # once for each value, never which
            self.warned = option
            log.warning("school_senders: %d not used (a domain many senders share, like a mail service or a school mail "
                        "platform, is refused: list the exact address there)", unused)
        return ok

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
        now, rows, close, mail, family = self.ledger.now(), [], [], None, False
        for row in self._rows(f"state IN {NEW}"):
            if row["day"] < self.today:
                self._set(row["key"], state="skipped")
            elif row["state"] != "fam_new":
                continue
            elif mail and _batch(row) != mail:
                continue  # next tick
            elif (seen := self._seen(row | {"at": ""} if row["shown"] == "day" else row)) in ("clear", "close"):
                family = self._family() if family is False else family
                on, waits = self._others(row, family)
                row["waits"], said = waits, [f"already on for {_days(on, row)}"] * bool(on) + [
                    f"another email says {_days(waits, row)}, not on yet"] * bool(waits)
                row["earlier"] = f" ({'; '.join(said)})" if said else ""
                (rows if seen == "clear" and not row["earlier"] else close).append(row)
                mail = _batch(row)
            elif seen == "there":
                self._set(row["key"], state="known")
            elif seen or now - datetime.fromisoformat(row["created_at"]) >= mail_dates.CHECK_WAIT:
                self._set(row["key"], state="found", shown="")
        if not mail:
            return
        midnight = iso(self.local.replace(hour=0, minute=0, second=0, microsecond=0))   # both in UTC: iso
        today = len(self._rows("batch LIKE ? AND wrote_at>=?", GROUP + "%", midnight))
        sender = (rows + close)[0]["sender"]  # one for all of them: _batch
        trusted, on = self._trusted(sender), self.option_on()
        go = on and trusted and len(rows) <= MAIL_CAP and today + len(rows) <= DAY_CAP
        if go:
            again = [r for r in close if r["earlier"]]
            both = "Add these days too" if len(again) > 1 else "Add this day too"
            asks = [(mail + "n", [r for r in close if not r["earlier"]], _ASK,
                     "One by that name is there at another time. Apply puts this on Family too. Leave it puts it on no "
                     "calendar."),
                    (mail + "o", again, ((both, "mail_dates_family"), ("Leave it", "mail_dates_skip")),
                     f"The earlier day stays on the calendar whatever you tap. {both} keeps both, and Leave it adds "
                     "nothing. If the day changed, tap Leave it and tell Cain to move the earlier one to the new day, or to "
                     "take it off." if not any(r["waits"] for r in again) else
                     f"{both} puts this on Family, and Leave it adds nothing. The other day has a card of its own. If the day "
                     "changed, tap Leave it on that one.")]
        else:
            why = "School dates ask first while school_dates is off. Apply puts it on Family" if not on else (
                "That's more than I add without asking. Apply puts it on Family") if trusted else (
                "This address isn't in school_senders. Apply puts these dates on Family and trusts no one. A school's "
                "dates go on by themselves once its address is in the list; any other sender asks every time")
            stays = " An earlier day stays on the calendar until you tell Cain to move it or take it off." * any(
                r["earlier"] for r in rows + close)
            asks = [(mail, sorted(rows + close, key=lambda r: r["day"]), _ASK,
                     f"{why}. Leave it puts it on no calendar.{stays}")]
        with self.ledger.tx() as db:
            for row in rows if go else []:
                day = {"told": "school_day", "at": "", "shown": f"day {row['at'] or ''}"} if row["shown"] == "day" else {
                    "told": "school_added"}
                self._set(row["key"], db, state="fam_add", batch=mail, told_batch=mail, wrote_at=iso(now), **day)
            for batch, ask, buttons, why in asks:
                for row in ask:
                    self._set(row["key"], db, state="fam_ask", batch=batch, told_batch=batch, told="", wrote_at="")
                if ask:
                    self.md._post_card({"key": batch}, "<b>From school mail, for the Family calendar?</b>\n"
                                       + "\n".join(self._line(r) + r["earlier"] for r in ask)
                                       + f"\nSent from: {render.escape(sender)}\n{why}", buttons, db)

    def _family(self) -> list | None:
        """[(day, title, uids)] still to come on Family, a year on; None when it can't be read."""
        start = self.local.replace(hour=0, minute=0, second=0, microsecond=0)
        read = self.md.family.items_between(start, start + mail_dates.AHEAD, self.md.tz)
        return [(str(x.occ.start if x.occ.all_day else x.occ.start.astimezone(start.tzinfo))[:10], x.occ.summary, caldav._uids(x.data))
                for x in read.items] if read else None

    def _others(self, row: dict, family: list | None) -> tuple[list[str], list[str]]:
        """The other days this same thing has, from anywhere but this email: on Family, or being put there; and still waiting
        for his answer. One name in the other is the same thing, so "Winter concert (Grades 3-5)" is, and Grade 2's isn't
        Grade 3's."""
        mine = self._names(row["what"])
        rows = [r for r in self._rows("message_id<>? AND day<>? AND day>=?", row["message_id"], row["day"], self.today)
                if self._same(mine, r["what"])]
        sure = ("fam_add", "to_family", "live") + (() if family is not None else ("fam_live", "family", "fam_theirs"))
        own = {"hm-" + r["key"] for r in self._rows("message_id=?", row["message_id"])}
        # When Family can't be read, what this wrote there is taken as still there.
        on = {r["day"] for r in rows if r["state"] in sure} | {
            day for day, title, uids in family or () if day != row["day"] and not own & set(uids) and self._same(mine, title)}
        waits = {r["day"] for r in rows if r["state"] in ("fam_new", "fam_ask", "found", "ask")}
        return sorted(on), sorted(waits - on)

    def _same(self, mine: frozenset, title: str) -> bool:
        its = self._names(title)
        return bool(mine and its) and (mine <= its or its <= mine)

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
                                       "is there, it stays until you take it off or tell Cain to.", _ASK, db)
                else:
                    self._say(text + "If it's on Family, it's still there: tell Cain if you want it off.", db)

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
            day = {"shown": "day", "at": row["shown"][4:]} if (row["shown"] or "")[:4] == "day " else {}  # its time back
            self._set(key, state="fam_new", told="", wrote_at="", told_batch="", **day)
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
            parts, new = [], ("school_added", "school_day")
            family = self._family() if any(r["told"] in new for r in rows) else None
            for told, head in _HEAD.items():
                lines = [self._line(r) + (f" (it's also on {_days(on, r)})" if r["told"] in new and (
                    on := self._others(r, family)[0]) else "") for r in rows if r["told"] == "school_" + told]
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
        return "Putting that on Family now. I'll say here how it went." if apply else mail_dates.LEFT_OFF

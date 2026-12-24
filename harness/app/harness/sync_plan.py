"""The one sync's planner (ONESYNC.md, Planning): from what was read, every block that should exist.

Pure: no I/O, no ledger, no clock. `now` comes in with the world, and drive times and places come
from the two lookups the engine passes, which read caches only. The same world and the same lookups
always give an equal Plan.

What it makes:
  * Family copies and trips, decided by family_copy.plan() (rule 1).
  * On Personal: kids blocks, "maybe busy" blocks for Family events not judged yet, a block for each
    Family event he goes to, school runs, and drives to and from the places he goes (rules 2 to 7).
  * Issues for what it can't settle: a place or a drive time not known yet, a drive that can't fit,
    a Family event not judged yet.

Two things the spec leaves open, settled here:
  * A copy inside a trip (family_copy's `quiet`) is followed if already there and never added. The
    planner can't read Family, so the engine says what's there: World.kept, the want keys of the copies
    it keeps live on Family and the copy keys (family_copy._key) of the old copier's live copies. A quiet
    copy whose want key or copy key is in it is planned (so it stays and follows its event); any other
    is left out: the trip's block already says he's away.
  * Timed wants are in UTC. An aware time in the hour repeated when summer time ends never equals
    one in another zone (PEP 495), so a local time there would never match what is read back. Every
    comparison of two times is made in UTC too (0.28.1): two times in one zone compare by their wall
    clocks, so in that repeated hour 1:30 the second time would count as before 1:45 the first time.
  * Drive times are rounded up to the quarter hour (DRIVE_ROUND), as drive blocks always have been
    (his rule of Nov 9). Whether a drive fits a gap is judged on the time as found, not rounded, and
    a drive straight on from the last stop is exactly the gap, so nothing he is out for shows free. A
    gap that holds the round trip home as found but not its two rounded blocks is tight (0.28.9): he goes
    straight on when that drive is known and fits (at one place, home and back). Otherwise he goes by
    home, and the drive there never starts before the previous stop's drive back ends (0.28.1): it is cut
    short (or left out). A drive back never runs past the next stop's start. A stop over before an
    earlier one is (a pickup during a visit at the school) is none he leaves from: the drive back or on is
    the earlier one's, from its end. With one drive home not known, a known one longer than the gap is said
    (impossible), unless he can go straight on.
  * Something of his at home is no stop, but when it lies wholly inside a gap he'd go straight on (or stay)
    in he goes by home for it (0.28.9), and in any gap, before the day's first stop or after its last, no
    block goes over it; one over the gap's edge changes nothing. A leg shorter than its drive raises an
    impossible issue, and what that drive still needs between things at home is a block of its own.
    A run's block starts no earlier than its end: a pickup keeps its drive home after it.
  * School runs go on for the school days of this week and next only (0.28.3: his rule of Nov 28,
    family_gmail.school_horizon, the one the old copier kept): from this Monday at midnight up to, not
    including, the Monday that follows next week. A later school day gets no run yet, and no issue; its runs
    come once that week is next week. An earlier one never gets a new run; one already on Gmail (in
    World.kept) is followed for as long as its day is read, like every other block.
  * A school run something he goes to is in the way of is the other parent's (0.28.3: the old copier's
    rule, family_gmail._ties_him_up and FamilyGmail._too_far, in this planner's measures; see _in_the_way).
    It gives no block and no issue and is no stop: every other block of the day comes out as if that run
    weren't there. The day's other run is judged on its own. So is a run he took off by hand.
  * A drop-off's block covers the drive home too, as a pickup's does (0.28.4: Dane, Dec 13). When he goes
    straight on to another stop it ends at the school, and that stop's own drive starts there.
  * Two school runs at different places with less time between them than the drive (0.28.3): which one is his
    can't be told, so the first stays, the later one gets no block and is no stop, and he is told once
    (RUN_OFF, which the engine sends him). Taking the first one off by hand gives him the later one.
  * An event he asked for on both calendars (0.28.3) is planned from each: nothing the App keeps says the two
    are one, and a guess could hide a real one. Alike, they give one "Busy (family)" block more over the same
    time and no second set of drives (_chain: two stops at one place).
"""
from __future__ import annotations

import hashlib
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Callable
from zoneinfo import ZoneInfo

from . import family_copy
from .family_gmail import SCHOOL_WEEKS, school_horizon
from .ical import MAX_SUMMARY
from .drive import is_a_call, same_place
from .sync_model import (ATTEND, CLS_ATTEND, CLS_KIDS, CLS_SCHOOL, CLS_UNKNOWN, COPY, DRIVE_BACK, DRIVE_THERE,
                         FAMILY, FOR_EVENT, IMPOSSIBLE, KIDS, MAYBE, PERSONAL, RUN_OFF, SCHOOL_DROP, SCHOOL_PICK, TRIP,
                         UNCLASSIFIED, UNPLACED, Issue, Plan, Src, Want, source_of, want_key)

NEAR_RUN = 180                 # minutes: an appointment further from a school run than this can't be in its way
DRIVE_ROUND = 15               # minutes: drive blocks are rounded up to whole quarter hours (Dane, Nov 9)
ONLINE = "online"              # what place() says for a video or phone event: no drive

# A block on Gmail, named for the event it is for (the owner's decision).
TITLES = {ATTEND: "{}", KIDS: "Watching kids ({})", MAYBE: "Maybe busy: {}", DRIVE_THERE: "Drive to {}",
          DRIVE_BACK: "Drive back from {}", SCHOOL_DROP: "School drop-off", SCHOOL_PICK: "School pickup"}
# How every block read before; one for a private event, or one with no name, still does.
PLAIN_TITLES = {ATTEND: "Busy (family)", KIDS: "Busy (watching kids)", MAYBE: "Maybe busy (family)",
                DRIVE_THERE: "Busy (drive there)", DRIVE_BACK: "Busy (drive back)",
                SCHOOL_DROP: "Busy (school drop-off)", SCHOOL_PICK: "Busy (school pickup)"}
_PT = re.compile(r"PT\b", re.ASCII)   # a title his work holds script widens by half an hour each side
MAX_PLACE = 300
# A name or a place is shown whole or not at all (_shared; the rule: ONESYNC.md, 11). What hides one: a link, an address
# to write to or a word for a password; digits not plainly a time, a date or a street; a word for a lock, Wi-Fi or a code
# with a value; a word for a booking or a payment with what looks like its code. A bare "Gate bluebird" is shown.
_NEVER = re.compile(r"(?i:://|\bhttps?\b|\w@|@[^\W\d]|[\w-]\.[a-z]{2,}\b"
                    r"|\b(?:passwd|pass\W?(?:word|code|phrase)|pwd?)s?(?![^\W\d_]))")
_CODE = r"(?:\w*code|pin|combo|combination|otp|log\W?in|pnr|cv[vc]|ssn|iban)s?(?![^\W\d_])"
_LOCK = (r"(?:gate|door|garage|entry|entrance|access|alarm|security|buzz(?:er)?|intercom|key(?:pad|\W?box|\W?safe)?|safe|vault"
         r"|(?:pad)?lock(?:er|\W?box)?|wi\W?fi)s?")
_BOOK = (r"(?:pass|booking|confirmation|reservation|res|conf|ref|reference|locator|order|ticket|account|acct|member|meeting id"
         r"|card|credit|debit|visa|amex|mastercard|routing|exp|expir(?:es|y|ation))s?")
_KEEPS = rf"(?:{_LOCK}|{_BOOK})"
_WORD = re.compile(rf"(?i:\b(?:{_CODE}|{_KEEPS}\b))")
_VALUED = re.compile(rf"(?i:^(?=.*\d).*\b(?:{_CODE}|{_LOCK}(?![^\W\d_])))")      # a part between commas
_STREET = (r"\b\d{1,5}[A-Z]?\s(?:(?:[A-Z][\w.'-]*|\d{1,3}(?:st|nd|rd|th))\s){1,4}(?:St|Ave|Rd|Blvd|Dr|Ln|Ct|Pl|Pkwy|Hwy|Cir"
           r"|Street|Avenue|Road|Boulevard|Drive|Lane|Court|Place|Way|Parkway|Highway|Circle)\b")
_MONTH = (r"(?i:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?"
          r"|nov(?:ember)?|dec(?:ember)?)\.?")
# Digits that are plainly a time or a date; or something else; and those that are when no booking or payment is named.
_WHEN = "|".join((
    r"(?<![\d:#*])(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]\.?m\b)?(?![\d:#*])",
    r"(?i:(?<![\d:#*])(?:1[0-2]|0?\d)(?:[0-5]\d)?\s?[ap]\.?m\b)", r"(?i:\b\d{1,2}(?:st|nd|rd|th)\b)",
    rf"\b{_MONTH}\s(?:3[01]|[12]\d|0?[1-9])(?!\d)(?:\s?[-\u2013]\s?(?:3[01]|[12]?\d)(?!\d))?(?:,?\s20[23]\d\b)?"))
_SLASH = r"|(?<![\w/])(?:1[0-2]|0?[1-9])/(?:3[01]|[12]\d|0?[1-9])(?:/(?:20)?[23]\d)?(?![\w/])"
_DATED = re.compile(_WHEN + _SLASH.replace("0?", ""))           # 04/28 may be a code
_PLAIN = re.compile("|".join((
    _WHEN,
    r"\$\d{1,3}(?:,\d{3})+(?:\.\d\d)?(?![\d-])",
    r"(?i:\b\d{1,3}\s?(?:k|mins?|hrs?|days?|miles?|kids)\b)",
    r"(?i:\b(?:room|rm|suite|ste|apt|unit|bldg|floor|ages?|grades?|class|hwy|route)\.?\s\d{1,4}(?:\s?[-\u2013]\s?\d{1,2})?[a-z]?\b)",
    rf"(?:^|(?<=[,\n(]\s)|(?<=\n)|(?<=\bat\s))(?:{_STREET}|\d{{1,5}}[A-Z]?\s(?=[A-Z][^\n]*,\s[A-Z]{{2}}\s\d{{5}}\b))",
    r"(?<=,\s)[A-Z]{2}\s\d{5}(?:-\d{4})?(?![\w-])|,\sUSA\b")))
_ALONE = re.compile("|".join((
    _STREET + _SLASH, r"(?<![\w-])20[23]\d(?![\w-])",
    r"(?<![\w-])(?:1[0-2]|[1-9])\s?[-\u2013]\s?(?:1[0-2]|[1-9])(?![\w-])",
    r"(?i:\bflight\b)\D{0,40}\b[A-Z][A-Z\d]\s?\d{1,4}\b")))
_NUMBER = re.compile(r"(?i:\b(?:(?:ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen"
                     r"|(?:twen|thir|for|fif|six|seven|eigh|nine)ty)|(zero|oh|one|two|three|four|five|six|seven|eight|nine))\b)")
_DIGITS = re.compile(r"\d(?:(?:[\s.:;#*/|+_\u2010-\u2015\u2212-]{1,3}|,)?\d){2}|\b(?=[^\W_]*\d)(?=\d*[^\W\d_])[^\W_]{4,}")
# Beside one of those words: a code's own look, or the way one is told ("code: x", "door code x").
_BESIDE = re.compile(r"\d(?:\D*\d){2}|\b[A-Z]{3,}\b|\b(?![A-Z]\d{1,2}\b)(?=[^\W_]*\d)(?=\d*[^\W\d_])[^\W_]{2,}")
_TOLD = re.compile(rf"(?is:\b(?:{_CODE}|{_KEEPS})(?:\s(?:no|num|number))?(?:\s?[:=#]\s?[^\W_]|'s\s|\s(?:is|are)\s)"
                   rf"|\b(?:{_KEEPS}\s(?:{_CODE}|(?:no|num|number|word)s?\b)|{_CODE}(?=\s\W))[\s:=#\u2013\u2014-]+[^\W_]"
                   rf"|\b{_CODE}\s(?:\w+\s/|\S*(?:[!?$%&*+=^_/\\|]|(?-i:[a-z][A-Z])))"
                   rf"|(?:[,;(\[]|\s[-\u2013\u2014])\s?{_LOCK}\s[^\W\d_]\w*\W*$"
                   rf"|\b{_LOCK}(?:\s\w+){{1,3}}(?:\s?[:=]\s?[^\W_]|\s(?:is|are)\s)"
                   rf"|[,;(\u2013\u2014-]\s?(?:booking|confirmation|reservation)\s[^\W_]"
                   rf"|\s(?:is|opens)\s(?:\w+\s){{1,3}}(?:{_CODE}|{_KEEPS}\b))")

_GOING = frozenset({"", "ACCEPTED", "TENTATIVE"})       # his answer, for a drive: his own, or he said yes
_NOT_GOING = frozenset({"DECLINED", "NEEDS-ACTION"})    # never copied
_DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
_DAY = r"(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*"
_HOURS = re.compile(rf"\s*((?:{_DAY})(?:\s*-\s*{_DAY})?(?:\s*,\s*{_DAY}(?:\s*-\s*{_DAY})?)*)"
                    r"\s+(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*", re.I)
_UTC = timezone.utc


@dataclass(frozen=True)
class Cfg:
    name: str                  # his first name for copy titles ("" = copies off)
    tz: str
    home: str                  # home as drive.py takes it (a street address or "lat, lon")
    work_days: frozenset[int]  # 0=Mon..6=Sun
    work_start: time
    work_end: time
    trip_miles: float = 100.0  # kept for the settings; trips come from family_copy's stays (rule 6)
    school_place: str = ""


def parse_work_hours(text: str) -> tuple[frozenset[int], time, time] | None:
    """"Mon-Fri 08:00-17:30" or "Mon,Wed,Fri 9:00-17:00" (a range may wrap: "Sat-Mon"). None when
    it isn't that, or the end isn't after the start."""
    m = _HOURS.fullmatch((text or "").replace("–", "-"))
    if not m:
        return None
    days: set[int] = set()
    for part in m.group(1).split(","):
        ends = [_DAYS.index(d.strip().lower()[:3]) for d in part.split("-")]
        first, last = ends[0], ends[-1]
        days.update((first + i) % 7 for i in range((last - first) % 7 + 1))
    h1, m1, h2, m2 = (int(m.group(i)) for i in range(2, 6))
    if h1 > 23 or h2 > 23 or m1 > 59 or m2 > 59:
        return None
    start, end = time(h1, m1), time(h2, m2)
    return (frozenset(days), start, end) if end > start else None


@dataclass
class World:
    personal: list[Src]
    family: list[Src]
    classes: dict[str, str]                        # Family source key -> CLS_*
    exceptions: frozenset[tuple[str, str, str]]    # (role, day, source key)
    cfg: Cfg
    now: datetime
    kept: frozenset[str] = frozenset()             # copies on Family (want keys and copy keys), school runs on Gmail
    held: frozenset[str] = frozenset()             # sources a read couldn't place ("cal|uid"): left as they are


# A day's stops, in time order. A school run is two stops at the school: the drop-off at the start
# and the pickup at the end, each a moment, not a stay. Each one's block holds the drive there and back.
EVENT, DROP, PICK = "event", "drop", "pick"
_ORDER = {DROP: 0, EVENT: 1, PICK: 2}
_RUN_ROLE = {DROP: SCHOOL_DROP, PICK: SCHOOL_PICK}
_RUN_LEG = {DROP: "drop", PICK: "pick"}
_FAIL = -1                     # a leg with no block, and an issue said for it


@dataclass
class _Stop:
    kind: str
    start: datetime            # UTC
    end: datetime              # UTC
    place: str
    src: Src
    what: str                  # how the issue names it
    there: int = _FAIL         # minutes, rounded; 0 = no drive needed
    back: int = _FAIL
    floor: datetime | None = None   # a drive straight on from the last stop starts no earlier than this
    since: datetime | None = None   # the drive there starts at this moment exactly (0.28.9)
    cap: datetime | None = None     # the drive back ends no later than this: something at home, or the next stop, begins
    split: bool = False             # the gap after it goes by home for something there: its way home is drawn alone
    rest: list[tuple[str, str, datetime, datetime]] = field(default_factory=list)   # what a cut drive still needs

    def sort_key(self):
        return (self.start, _ORDER[self.kind], self.end, self.src.key)


def plan(world: World, *, drive: Callable[[str, str], float | None],
         place: Callable[[str], str | None]) -> Plan:
    cfg = world.cfg
    zone = ZoneInfo(cfg.tz)
    out = Plan()
    personal = sorted(world.personal, key=_src_order)
    family = sorted(world.family, key=_src_order)
    issues = _Issues(out, world.now, zone)

    trip_days = _copies(out, personal, cfg, zone, world.kept)
    out.trip_days = frozenset(trip_days)
    _family_blocks(out, issues, family, world.classes, cfg, zone)
    at_home: dict[date, list[tuple[datetime, datetime, Src]]] = {}
    stops = _stops(issues, personal, family, world, zone, trip_days, place, at_home)
    busy = _busy(personal, family, world.classes, stops)
    for day in sorted(stops):
        his = [s for s in stops[day] if s.kind == EVENT or not (
            (_RUN_ROLE[s.kind], _day(s.src.start, zone), s.src.key) in world.exceptions
            or _in_the_way(s, busy, cfg.home, drive))]
        his = _one_run_at_a_time(sorted(his, key=_Stop.sort_key), issues, drive)
        _chain(his, issues, cfg.home, drive, at_home.get(day, []))
        for stop in his:
            _legs(out, stop, zone)
    if world.exceptions:
        out.wants = {k: w for k, w in out.wants.items()
                     if w.role in (COPY, TRIP) or (w.role, w.day, w.source) not in world.exceptions}
    if world.held:
        # A source that couldn't be read whole gets no want: its blocks are kept as they are (the engine
        # leaves every block owned for it alone), never made, moved or taken off on a partial reading.
        out.held = frozenset(world.held)
        out.wants = {k: w for k, w in out.wants.items() if not out.holds(w.source)}
    out.wants = dict(sorted(out.wants.items()))
    out.issues = dict(sorted(out.issues.items()))
    return out


# -- rule 1: copies and trips on Family ------------------------------------------------------------

def _copies(out: Plan, personal: list[Src], cfg: Cfg, zone: ZoneInfo,
            kept: frozenset[str] = frozenset()) -> set[date]:
    """Family copies (when his name is set) and the days he's away. Trips are worked out even with
    copies off: they still keep school runs and local drives off those days (rule 6). A copy inside a
    trip is planned only when it is already on Family (its want key or copy key in `kept`)."""
    sources = [s for s in personal if not s.ours and not s.cancelled and not s.transparent
               and s.partstat.upper() not in _NOT_GOING]
    by_copy = {family_copy._key(s.occurrence()): s for s in sources}
    planned = family_copy.plan([s.occurrence() for s in sources], cfg.name or "x", cfg.tz, _shared)
    away: set[date] = set()
    stays = []
    for copy_key in sorted(planned):
        fw = planned[copy_key]
        src = by_copy[copy_key]
        if fw.word == family_copy.TRIP:
            day = fw.start
            while day < fw.end:
                away.add(day)
                day += timedelta(days=1)
            stays.append((src, fw.start, fw.end - timedelta(days=1)))
        if not cfg.name:
            continue
        role = TRIP if fw.word == family_copy.TRIP else COPY
        key = want_key(role, src.key)
        if fw.quiet and key not in kept and copy_key not in kept:
            continue                # inside a trip: followed if already there, never added
        all_day = not isinstance(fw.start, datetime)
        start, end = (fw.start, fw.end) if all_day else (_utc(fw.start, zone), _utc(fw.end, zone))
        out.wants[key] = Want(FAMILY, key, role, fw.title, start, end, all_day, src.key,
                              _day(fw.start, zone), free=False)
    out.away = tuple(sorted(_away(stays, [s for s in sources if _timed(s)], zone)))
    return away


CONNECTION = timedelta(hours=4)     # flights further apart than this aren't one way out
_DRIVE_OUT = re.compile(r"\s*driv(?:e|ing) to (.+)", re.I)
_DRIVE_HOME = re.compile(r"\s*driv(?:e|ing)(?= (?:back|home|from)\b)(?: back)?(?: home)?(?: from (.+))?\s*", re.I)


def _away(stays: list[tuple[Src, date, date]], timed: list[Src], zone: ZoneInfo) -> list[tuple[datetime, datetime]]:
    """When he is away (UTC, rule 6), from his stays, each with its first and last day. One with times: those. An
    all-day one says nothing of when he leaves or is back: it's the whole of each day with a night away before it
    and one after it (its own, or those of a stay that shares the day). On the day he leaves it's only from the start
    of a flight or drive of the trip, on the day he is back only to the end of one, and with none not at all: a block
    too many does less harm than one missing."""
    out = []
    for stay, first, last in stays:
        if not stay.all_day:
            out.append((_utc(stay.start, zone), _utc(stay.end, zone)))
            continue
        for n in range((last - first).days + 1):
            day = first + timedelta(days=n)
            lo, hi = (_utc(datetime.combine(d, time(0), zone), zone) for d in (day, day + timedelta(days=1)))
            if not any(a < day <= b for _, a, b in stays):          # he leaves
                gone = sorted((_utc(s.start, zone), _utc(s.end, zone)) for s in timed
                              if _local(s.start, zone).date() == day and _of_trip(s, stay, _DRIVE_OUT))
                if not gone:
                    continue
                lo, there = gone[0]
                for start, end in gone[1:]:
                    lo = start if start - there > CONNECTION else lo       # the one before was another trip's
                    there = max(there, end)
            if not any(a <= day < b for _, a, b in stays):          # he comes back
                back = [_utc(s.end, zone) for s in timed
                        if day in (_local(s.start, zone).date(), _local(s.end, zone).date())
                        and _of_trip(s, stay, _DRIVE_HOME)]
                if not back:
                    continue
                hi = max(back)
            out.append((lo, hi))
    return out


def _of_trip(src: Src, stay: Src, drive: re.Pattern) -> bool:
    """A flight (family_copy's), or a drive this way that names the stay's place, or home on the way back."""
    occ = src.occurrence()
    if not family_copy.is_gmail(occ) or not family_copy._his(occ):
        return False
    if family_copy._is_flight(occ):
        return True
    m = drive.fullmatch(src.title)
    if not m:
        return False
    if m.group(1) is None:
        return True                 # "Drive home"
    said = set(re.findall(r"\w+", m.group(1).casefold())) - {"the"}
    return bool(said) and said <= set(re.findall(r"\w+", f"{stay.title} {stay.location}".casefold()))


# -- rules 2, 3 and 7: blocks for Family events --------------------------------------------------

def _family_blocks(out: Plan, issues: "_Issues", family: list[Src], classes: dict[str, str], cfg: Cfg,
                   zone: ZoneInfo) -> None:
    for src in family:
        if not _timed(src):
            continue
        cls = classes.get(src.key, CLS_UNKNOWN)
        day = _day(src.start, zone)
        if cls == CLS_ATTEND:
            _block(out, src, ATTEND, "", _utc(src.start, zone), _utc(src.end, zone), day)
        elif cls in (CLS_KIDS, CLS_UNKNOWN):
            span = _work_overlap(src, cfg, zone)
            parts = _home_parts(span, out.away) if span is not None else []
            if not parts:
                continue
            for i, (lo, hi) in enumerate(parts):
                _block(out, src, KIDS if cls == CLS_KIDS else MAYBE, f"part{i + 1}" if i else "", lo, hi, day)
            if cls == CLS_UNKNOWN:
                issues.add(UNCLASSIFIED, src, f"{_name(src)} on {_at(src.start, zone)} isn't sorted yet, "
                                              "so it shows as maybe busy.")


def _tidy(text: str) -> str:
    """On one line, single spaces, with nothing unseen in it but what joins an emoji."""
    seen = (c for c in " ".join(text.split()) if c == "\u200d" or unicodedata.category(c) not in ("Cc", "Cf", "Cs"))
    return " ".join(unicodedata.normalize("NFC", "".join(seen)).split())


def _shared(text: str) -> str:
    """The name or place, tidied: whole, or nothing at all when it might tell a secret."""
    text = _tidy(text)
    return "" if _tells(text) else text


def _tells(text: str) -> bool:
    seen = "".join(c for c in unicodedata.normalize("NFKD", text)
                   if unicodedata.category(c)[0] != "M" and c != "\u200d")
    if any(map(_VALUED.search, re.split(r"[,;\n]", _DATED.sub(" ~ ", seen)))):
        return True
    left = _PLAIN.sub(" ~ ", seen)
    word = _WORD.search(left)
    if not re.search(rf"(?i:\b{_BOOK}\b)", left):
        left = _ALONE.sub(" ~ ", left)
    left = _NUMBER.sub(lambda m: "1" if m[1] or not word else "11", left)
    return bool(_NEVER.search(seen) or _DIGITS.search(left)
                or word and (_TOLD.search(left) or _BESIDE.search(_WORD.sub(" ~ ", left))))


def _place(src: Src) -> str:
    """Its place on one line; none if it has no letters, is too long to show whole, has a "#" after a number, or might
    tell a secret, alone or with the title."""
    place = _tidy(", ".join(x.strip(" ,") for x in src.location.splitlines() if x.strip(" ,")))
    if len(place) > MAX_PLACE or not any(map(str.isalpha, place)) or re.search(r"\d[^,]*#", place):
        return ""
    return "" if _tells(place) or _tells(f"{_tidy(src.title)}\n{place}") else place


def _block(out: Plan, src: Src, role: str, leg: str, start: datetime, end: datetime, day: str) -> None:
    """A block on Gmail named for this event, with its place when it is over the event itself. A private event's
    says only what it always did, and is marked private."""
    key, name, free = want_key(role, src.key, leg), _shared(src.title), role == MAYBE
    cut = len(src.title) >= MAX_SUMMARY         # by the reader: what came after might have told a secret
    if src.private or cut or name in ("", "(no title)"):
        out.wants[key] = Want(PERSONAL, key, role, PLAIN_TITLES[role], start, end, False, src.key, day, free=free)
        return
    title = TITLES[role].format(name)
    if _PT.match(title):
        title = "Family: " + title         # its drives have blocks of their own: never widened on top of them
    out.wants[key] = Want(PERSONAL, key, role, title, start, end, False, src.key, day,
                          location=_place(src) if role in FOR_EVENT else "", private=False, free=free)


def _work_overlap(src: Src, cfg: Cfg, zone: ZoneInfo) -> tuple[datetime, datetime] | None:
    """The part of a one-day event inside his work hours, in his time zone. None for a multi-day
    event, a day off, or no overlap."""
    start, end = _utc(src.start, zone), _utc(src.end, zone)
    first = start.astimezone(zone)
    if (end - timedelta(microseconds=1)).astimezone(zone).date() != first.date() \
            or first.weekday() not in cfg.work_days:
        return None
    d = first.date()
    open_ = _utc(datetime.combine(d, cfg.work_start, zone), zone)
    close = _utc(datetime.combine(d, cfg.work_end, zone), zone)
    lo, hi = max(start, open_), min(end, close)          # in UTC: right in the repeated hour too
    return (lo, hi) if lo < hi else None


def _home_parts(span: tuple[datetime, datetime], away) -> list[tuple[datetime, datetime]]:
    """The parts of a work overlap (UTC, within one local day) while he isn't away (_away)."""
    parts = [span]
    for gone, back in away:
        parts = [p for lo, hi in parts
                 for p in ((lo, min(hi, gone)), (max(lo, back), hi)) if p[0] < p[1]]
    return parts


# -- rules 4, 5 and 6: the day's stops, and the drives between them ------------------------------

def _stops(issues: "_Issues", personal: list[Src], family: list[Src], world: World, zone: ZoneInfo,
           trip_days: set[date], place: Callable[[str], str | None],
           at_home: dict[date, list[tuple[datetime, datetime, Src]]]) -> dict[date, list[_Stop]]:
    """Every place he goes, by day, leaving out trip days. One whose place isn't known yet raises
    an issue and is no stop: the stops around it chain as if it weren't there. A school day is a stop
    only when it starts this week or next; one of last week only for a run already on Gmail. What he
    has at home is no stop: it goes into `at_home` by day (in UTC), for _chain."""
    cfg, classes = world.cfg, world.classes
    until = school_horizon(world.now, cfg.tz)
    monday = datetime.combine(until.date() - timedelta(weeks=SCHOOL_WEEKS), time(0), zone)
    days: dict[date, list[_Stop]] = {}

    def add(kind: str, src: Src, start: datetime, end: datetime, where: str | None, what: str) -> None:
        if where is None:
            issues.add(UNPLACED, src, f"No drive time for {what} on {_at(src.start, zone)}: "
                                      "the place isn't known yet.")
            return
        if where == ONLINE:
            return
        if same_place(where, cfg.home):
            if kind == EVENT:
                at_home.setdefault(_local(start, zone).date(), []).append((_utc(start, zone), _utc(end, zone), src))
            return
        days.setdefault(_local(start, zone).date(), []).append(
            _Stop(kind, start.astimezone(_UTC), end.astimezone(_UTC), where, src, what))

    for src in personal:
        if not _goes(src) or _local(src.start, zone).date() in trip_days:
            continue
        add(EVENT, src, src.start, src.end, place(src.location.strip()), _name(src))
    for src in family:
        if not _timed(src) or _local(src.start, zone).date() in trip_days:
            continue
        cls = classes.get(src.key, CLS_UNKNOWN)
        if cls == CLS_ATTEND and src.location.strip():
            add(EVENT, src, src.start, src.end, place(src.location.strip()), _name(src))
        elif cls == CLS_SCHOOL and _utc(src.start, zone) < _utc(until, zone):
            runs = [kind for kind in (DROP, PICK) if _utc(src.start, zone) >= _utc(monday, zone)
                    or want_key(_RUN_ROLE[kind], src.key, _RUN_LEG[kind]) in world.kept]
            if not runs:
                continue
            where = place(src.location.strip()) if src.location.strip() else None
            if where in (None, ONLINE):
                where = cfg.school_place.strip() or None
            if DROP in runs:
                add(DROP, src, src.start, src.start, where, "the school drop-off")
            if PICK in runs:
                add(PICK, src, src.end, src.end, where, "the school pickup")
    return days


def _busy(personal: list[Src], family: list[Src], classes: dict[str, str],
          stops: dict[date, list[_Stop]]) -> list[tuple[datetime, datetime, str]]:
    """When he is taken, in UTC, and where: his own timed, busy appointments that he goes to, and the Family
    events he attends. Whatever day one starts on, and with a place or without one ("": a call, one at home,
    or a place not known), so this is worked out apart from the stops, which only lend their places."""
    places = {s.src.key: s.place for day in stops.values() for s in day if s.kind == EVENT}
    his = [s for s in personal if _timed(s) and s.partstat.upper() in _GOING]
    his += [s for s in family if _timed(s) and classes.get(s.key, CLS_UNKNOWN) == CLS_ATTEND]
    return [(_utc(s.start, _UTC), _utc(s.end, _UTC), places.get(s.key, "")) for s in his]


def _in_the_way(run: _Stop, busy: list[tuple[datetime, datetime, str]], home: str,
                drive: Callable[[str, str], float | None]) -> bool:
    """Whether something he goes to is in the way of this school run, so the other parent has it.
    The old copier's rule (family_gmail._ties_him_up and FamilyGmail._too_far), with the planner's own drive
    times in place of its fixed quarter hour:
      * an appointment going on at the moment of the run (the school day's start or end);
      * one before it that leaves less than the drive to the school, from its place, or from home when it
        has no place that is a stop (a call, or one at home);
      * one after it, at a place, that starts sooner than the drive from the school to it. One with no place
        after the run doesn't count: he can go straight on.
    Never one at the school itself (he is there), nor one over NEAR_RUN away. A drive time not known yet
    takes no run away: a block too many only shows him busy."""
    at = run.start                                         # a run's start and end are the one moment
    for start, end, where in busy:
        if where and same_place(where, run.place):
            continue
        if start <= at < end:
            return True
        if end <= at:
            gap, legs = (at - end).total_seconds() / 60, (where or home, run.place)
        elif where:
            gap, legs = (start - at).total_seconds() / 60, (run.place, where)
        else:
            continue
        if gap >= NEAR_RUN:
            continue
        need = drive(*legs)
        if isinstance(need, (int, float)) and need > gap:
            return True
    return False


def _one_run_at_a_time(stops: list[_Stop], issues: "_Issues", drive: Callable[[str, str], float | None]) -> list[_Stop]:
    """The day's stops without a school run he can't reach from the school run before it, at another place.
    Which of the two is his can't be told, so the later one is left out, before any drive is worked out, and
    he is told."""
    out: list[_Stop] = []
    last: _Stop | None = None
    for stop in stops:
        if stop.kind != EVENT:
            if last is not None and not same_place(last.place, stop.place):
                gap, need = (stop.start - last.end).total_seconds() / 60, drive(last.place, stop.place)
                if isinstance(need, (int, float)) and need > gap:
                    issues.run_off(stop, last, need, gap)
                    continue
            last = stop
        out.append(stop)
    return out


def _chain(stops: list[_Stop], issues: "_Issues", home: str, drive: Callable[[str, str], float | None],
           at_home: list[tuple[datetime, datetime, Src]] = ()) -> None:
    """Each stop's drive there and drive back, in minutes. From home, or straight on from the last
    stop when the gap between them is shorter than a round trip home. None between two stops at
    one place he stays at. Tight gaps and `at_home` (UTC): the module's notes (0.28.9)."""

    def lookup(origin: str, dest: str) -> float | None:
        found = drive(origin, dest)
        return float(found) if isinstance(found, (int, float)) and found >= 0 else None

    def unknown(stop: _Stop) -> None:
        issues.add(UNPLACED, stop.src, f"No drive time for {stop.what} on {issues.at(stop.src.start)}: "
                                       "the drive time isn't known yet.")

    def from_home(stop: _Stop, minutes: float | None) -> None:
        if minutes is None:
            unknown(stop)
        else:
            stop.there = _round(minutes)

    def to_home(stop: _Stop, minutes: float | None) -> None:
        if minutes is None:
            unknown(stop)
        else:
            stop.back = _round(minutes)

    def too_far(stop: _Stop, minutes: float, gap: float) -> None:
        issues.add(IMPOSSIBLE, stop.src,
                   f"No time to get to {stop.what} on {issues.at(stop.src.start)}: the drive from "
                   f"{prev.what} takes {math.ceil(minutes)} minutes, and there {_minutes_between(gap)}.")

    def inside(lo: datetime | None, hi: datetime | None) -> list[tuple[datetime, datetime, Src]]:
        # Only what lies wholly inside the gap counts (None: the day's own edge): one over its edge (a day working
        # from home, a contractor there from before the last stop ends) leaves the gap as it would be without it.
        return sorted((x for x in at_home if (lo is None or lo <= x[0]) and x[0] < x[1] and (hi is None or x[1] <= hi)),
                      key=lambda x: (x[0], x[2].key))

    def back_by(stop: _Stop, minutes: float, busy: list, until: datetime | None = None) -> datetime:
        """The drive back ends when the first thing at home begins. One he can't make by then is said, and what is
        left of the drive as found, up to `until`, is kept clear of the things at home. When that drive ends."""
        first, _, src = busy[0]
        to_it, end = (first - stop.end).total_seconds() / 60, stop.end + timedelta(minutes=math.ceil(minutes))
        stop.cap = first
        if to_it < minutes:
            issues.add(IMPOSSIBLE, src,
                       f"No time to get home for {_name(src)} on {issues.at(src.start)}: the drive from "
                       f"{stop.what} takes {math.ceil(minutes)} minutes, and there {_minutes_between(to_it)}.")
            stop.rest += [(DRIVE_BACK, _leg(stop, "back", after), s, e) for s, e, after, _ in
                          _clear(first, end if until is None else min(end, until), busy)]
        return max(first, end)

    def there_from(stop: _Stop, minutes: float, busy: list, since: datetime | None = None) -> datetime:
        """The drive there starts when the last thing at home ends (returned). Said and kept as in back_by, but none
        of it before `since`."""
        last = max(e for _, e, _ in busy)
        from_it, start = (stop.start - last).total_seconds() / 60, stop.start - timedelta(minutes=math.ceil(minutes))
        if from_it < minutes:
            issues.add(IMPOSSIBLE, stop.src,
                       f"No time to get to {stop.what} on {issues.at(stop.start)}: the drive from "
                       f"home takes {math.ceil(minutes)} minutes, and there {_minutes_between(from_it)}.")
            start = start if since is None else max(start, since)
            stop.rest += [(DRIVE_THERE, _leg(stop, "there", then), s, e) for s, e, _, then in _clear(start, last, busy)]
        return last

    prev: _Stop | None = None                              # the stop he leaves from: of those begun, the last to end
    for stop in stops:
        if prev is None:
            home_out, busy = lookup(home, stop.place), inside(None, stop.start)
            from_home(stop, home_out)
            if busy and home_out is not None:
                stop.floor = there_from(stop, home_out, busy)
            prev = stop
            continue
        gap = (stop.start - prev.end).total_seconds() / 60
        here = same_place(prev.place, stop.place)
        home_back, home_out = lookup(prev.place, home), lookup(home, stop.place)
        round_trip = None if home_back is None or home_out is None else home_back + home_out
        busy = inside(prev.end, stop.start)
        # With one drive home known and longer than the gap, he can't go by home whatever the other one is.
        no_home = round_trip is None and max(home_back or 0, home_out or 0) > gap
        if gap < 0:                                        # begun before the last one is over: no way there between them
            straight = 0.0 if here else lookup(prev.place, stop.place)
            stop.there, stop.back = 0 if here else _FAIL, 0
            if straight is None:
                unknown(stop)
            elif not here:
                too_far(stop, straight, gap)
            if stop.end < prev.end:                        # and over before it: he leaves from the last one, then
                continue
            prev.back = 0
        elif here and (round_trip is None or gap < round_trip):
            prev.back, stop.there = 0, 0                   # he stays where he is
            if busy and round_trip is not None:
                src = busy[0][2]
                issues.add(IMPOSSIBLE, src,
                           f"No time to get home for {_name(src)} on {issues.at(src.start)}: the drive home from "
                           f"{prev.what} and back to {stop.what} takes {math.ceil(round_trip)} minutes, and there "
                           f"{_minutes_between(gap)}.")
        elif no_home and not busy and _fits(straight := lookup(prev.place, stop.place), gap):
            prev.back, stop.there, stop.since = 0, _round(straight), prev.end
        elif round_trip is None:
            to_home(prev, home_back)                       # the one that's known goes by home
            from_home(stop, home_out)
            prev.cap, stop.floor = stop.start, prev.end    # and no further than the other stop
            if busy and home_back is not None:
                back_by(prev, home_back, busy, stop.start)
            elif busy:
                stop.floor = there_from(stop, home_out, busy, prev.end) if home_out is not None else prev.end
            elif no_home:
                leg = f"home from {prev.what}" if home_out is None else "from home"
                issues.add(IMPOSSIBLE, stop.src,
                           f"No time to go home before {stop.what} on {issues.at(stop.start)}: the drive {leg} takes "
                           f"{math.ceil(home_back or home_out)} minutes, and there {_minutes_between(gap)}.")
        elif gap >= _round(home_back) + _round(home_out):  # both blocks, as they show, fit
            prev.back, stop.there = _round(home_back), _round(home_out)
            if busy:                                       # and keep off what he has at home between them
                back_by(prev, home_back, busy)
                stop.floor = there_from(stop, home_out, busy)
        else:
            tight = gap >= round_trip
            straight = 0.0 if here else lookup(prev.place, stop.place)
            if busy and (tight or _fits(straight, gap)):
                # He goes by home for what he has there, and no block goes over it: the drive back ends when
                # it begins, the drive there starts when the last of it ends. A leg he can't make is said.
                last = max(e for _, e, _ in busy)
                stop.there, stop.since = _round(home_out), there_from(
                    stop, home_out, busy, back_by(prev, home_back, busy, last))
                prev.back, prev.split = max(0, math.ceil((prev.cap - prev.end).total_seconds() / 60)), True
            elif tight and not _fits(straight, gap):
                prev.back, stop.there = _round(home_back), _round(home_out)   # by home, cut short below
                prev.cap = stop.start
            elif straight is None:
                prev.back = 0
                unknown(stop)
            elif gap < straight:
                prev.back = 0
                too_far(stop, straight, gap)
            else:
                prev.back, stop.there = 0, _round(straight)  # his way on is this stop's drive there
                stop.since = prev.end                      # he is out for the whole gap: the block is all of it
        if prev.back > 0 and stop.since is None:
            # The drive there starts no earlier than the drive back from the last stop ends: rounded up,
            # the two can be longer than the gap even when the drives as found fit it.
            floor = prev.end + timedelta(minutes=prev.back)
            floor = floor if prev.cap is None else min(floor, prev.cap)
            stop.floor = floor if stop.floor is None else max(stop.floor, floor)
        prev = stop
    if prev is not None:
        home_back, busy = lookup(prev.place, home), inside(prev.end, None)
        to_home(prev, home_back)
        if busy and home_back is not None:
            back_by(prev, home_back, busy)


def _clear(lo: datetime, hi: datetime, busy: list[tuple[datetime, datetime, Src]]) -> list[tuple]:
    """What of lo to hi is under none of `busy` (in time order): (from, to, what it follows, what comes next)."""
    out, after = [], None
    for s, e, src in busy:
        if lo < min(s, hi):
            out.append((lo, min(s, hi), after, src))
        if e > lo:
            lo, after = e, src
    return out + [(lo, hi, after, None)] if lo < hi else out


def _leg(stop: _Stop, way: str, beside: Src) -> str:
    """The leg of a piece of a drive (_Stop.rest), named after the thing at home it begins or ends at, so that a
    piece keeps its block when another one comes or goes."""
    return f"{stop.kind}-{way}-{hashlib.sha256(beside.key.encode()).hexdigest()[:8]}"


def _legs(out: Plan, stop: _Stop, zone: ZoneInfo) -> None:
    src, day = stop.src, _day(stop.src.start, zone)

    def put(role: str, leg: str, start: datetime, end: datetime) -> None:
        if end > start:
            _block(out, src, role, leg, start.astimezone(_UTC), end.astimezone(_UTC), day)

    def before(at: datetime, minutes: int) -> datetime:
        if stop.since is not None:
            return stop.since                              # the gap, exactly; at or after `at` gives no way there
        start = at - timedelta(minutes=minutes)
        return max(start, stop.floor) if stop.floor is not None else start

    def after(at: datetime, minutes: int) -> datetime:
        end = at + timedelta(minutes=minutes)
        return max(at, min(end, stop.cap)) if stop.cap is not None else end

    if stop.kind == EVENT or stop.there != _FAIL or stop.split:
        for role, leg, start, end in stop.rest:
            put(role, leg, start, end)
    if stop.kind == EVENT:
        if stop.there > 0 or (stop.since is not None and stop.there != _FAIL):
            put(DRIVE_THERE, "there", before(stop.start, stop.there), stop.start)
        if stop.back > 0:
            put(DRIVE_BACK, "back", stop.end, after(stop.end, stop.back))
    elif stop.there == _FAIL:
        if stop.split and stop.back > 0:
            # No way there (said), but a gap split for something at home gave it a way home: that alone is drawn,
            # from the run's moment up to what he has at home (review round 1 of 0.28.9).
            moment = stop.start if stop.kind == DROP else stop.end
            put(_RUN_ROLE[stop.kind], _RUN_LEG[stop.kind], moment, after(moment, stop.back))
    elif stop.kind == DROP:                                # a way home not known yet still leaves the way there
        put(SCHOOL_DROP, "drop", before(stop.start, stop.there), after(stop.start, max(0, stop.back)))
    elif stop.back != _FAIL or stop.since is not None:
        # A pickup that holds a whole gap keeps it though its way on fails: that gap is his drive to it (0.28.9).
        put(SCHOOL_PICK, "pick", before(stop.end, stop.there), after(stop.end, max(0, stop.back)))


# -- small pieces ----------------------------------------------------------------------------------

class _Issues:
    """Issues keyed by kind and source: the first said for a source stands. None for an event that
    has started: there's nothing left to settle."""

    def __init__(self, out: Plan, now: datetime, zone: ZoneInfo):
        self.out, self.now, self.zone = out, now, zone

    def at(self, when) -> str:
        return _at(when, self.zone)

    def add(self, kind: str, src: Src, detail: str) -> None:
        due = _aware(src.start, self.zone)
        if _utc(due, self.zone) <= _utc(self.now, self.zone):
            return
        key = f"{kind}|{src.key}"
        self.out.issues.setdefault(key, Issue(key, kind, detail, due))

    def run_off(self, run: _Stop, first: _Stop, need: float, gap: float) -> None:
        """A school run left off for the one before it: due at once, so he hears of it while he can still act.
        One for each run (a school day has two), and none for a run that is over."""
        if run.start <= _utc(self.now, self.zone):
            return
        what = {DROP: "drop-off", PICK: "pickup"}
        key = f"{RUN_OFF}|{run.src.key}|{_RUN_LEG[run.kind]}"
        leave = min(first.start, run.start - timedelta(minutes=need))    # when one of the two needs him on the road
        self.out.issues[key] = Issue(key, RUN_OFF, (
            f"I left one school run off your calendar: the {what[run.kind]} for {_name(run.src)} on "
            f"{self.at(run.start)}. It's too close to the {what[first.kind]} for {_name(first.src)} at "
            f"{_clock(first.start, self.zone)}: the drive between them takes {math.ceil(need)} minutes, and there "
            f"{_minutes_between(gap)}."),
            _aware(self.now, self.zone), leave)


def _src_order(src: Src):
    return (src.key, _utc(src.start, _UTC), _utc(src.end, _UTC), src.title, src.location, src.ext_id)


def _timed(src: Src) -> bool:
    """A timed, busy event that is not one of ours and not cancelled."""
    return (not src.ours and not src.cancelled and not src.transparent and not src.all_day
            and isinstance(src.start, datetime) and _after_utc(src.end, src.start))


def _goes(src: Src) -> bool:
    """His own in-person event: timed, busy, his or answered yes, with a place that isn't a call."""
    return (not src.ours and not src.cancelled and not src.transparent and not src.all_day
            and isinstance(src.start, datetime) and _after_utc(src.end, src.start)
            and src.partstat.upper() in _GOING and bool(src.location.strip())
            and not is_a_call(src.title, src.location))


def _after_utc(end, start) -> bool:
    """end is later than start, by the moments they name (UTC), not their wall clocks."""
    if isinstance(end, datetime) and isinstance(start, datetime):
        return _utc(end, _UTC) > _utc(start, _UTC)
    return end > start


def _fits(minutes: float | None, gap: float) -> bool:
    """A drive that is known and no longer, as found, than the gap."""
    return minutes is not None and minutes <= gap


def _round(minutes: float) -> int:
    return max(0, math.ceil(minutes / DRIVE_ROUND - 1e-9) * DRIVE_ROUND)


def _aware(when, zone) -> datetime:
    if isinstance(when, datetime):
        return when if when.tzinfo else when.replace(tzinfo=zone)
    return datetime.combine(when, time(0), zone)


def _local(when: datetime, zone: ZoneInfo) -> datetime:
    return _aware(when, zone).astimezone(zone)


def _utc(when: datetime, zone: ZoneInfo) -> datetime:
    return _aware(when, zone).astimezone(_UTC)


def _day(when, zone: ZoneInfo) -> str:
    return (_local(when, zone).date() if isinstance(when, datetime) else when).isoformat()


def _name(src: Src) -> str:
    return " ".join(src.title.split()) or "an event"


def _at(when, zone: ZoneInfo) -> str:
    local = _local(when, zone) if isinstance(when, datetime) else None
    if local is None:
        return f"{when:%a %b} {when.day}"
    return f"{local:%a %b} {local.day} at {_clock(when, zone)}"


def _clock(when: datetime, zone: ZoneInfo) -> str:
    local = _local(when, zone)
    return f"{local.hour % 12 or 12}:{local:%M} {'PM' if local.hour >= 12 else 'AM'}"


def _minutes_between(gap: float) -> str:
    if gap <= 0:
        return "is no time between"
    n = math.floor(gap)
    return f"{'is' if n == 1 else 'are'} {n} minute{'' if n == 1 else 's'} between"


def standing(detail: str) -> str:
    """A left-off run's words (_Issues.run_off) without the date, its weekday kept: the same for the same choice
    in a later week, and other words once a time, a drive or a school in it changes."""
    return re.sub(r" on ([A-Z][a-z]{2}) [A-Z][a-z]{2} \d{1,2} at ", r" on \1 at ", detail)


def run_slot(key: str, detail: str) -> str | None:
    """A left-off run's place in its series (_Issues.run_off's key and words): the series ("cal|uid"), the run and
    the weekday. None for a one-off: nothing later is the same run."""
    src, _, leg = key.partition("|")[2].rpartition("|")
    day = re.search(r" on ([A-Z][a-z]{2}) [A-Z][a-z]{2} \d{1,2} at ", detail)
    if not src.rpartition("|")[2] or day is None:
        return None
    return f"{source_of(src)}|{leg}|{day.group(1)}"

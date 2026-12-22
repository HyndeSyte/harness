"""The one sync's planner (ONESYNC.md, Planning): from what was read, every block that should exist.

Pure: no I/O, no ledger, no clock. `now` comes in with the world, and drive times and places come
from the two lookups the engine passes, which read caches only. The same world and the same lookups
always give an equal Plan.

What it makes:
  * Family copies, picked by how he shows each event (_for_family), and trips, worked out by
    family_copy.plan() (rule 1).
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

from . import family_copy, google_cal, ical
from .family_gmail import SCHOOL_WEEKS, school_horizon
from .drive import is_a_call, same_place
from .sync_model import (ATTEND, CLS_ATTEND, CLS_KIDS, CLS_SCHOOL, CLS_UNKNOWN, COPY, DRIVE_BACK, DRIVE_THERE,
                         FAMILY, FOR_EVENT, IMPOSSIBLE, KIDS, MAYBE, PERSONAL, RUN_OFF, SCHOOL_DROP, SCHOOL_PICK, TRIP,
                         UNCLASSIFIED, UNPLACED, Issue, Plan, Src, Want, want_key)

NEAR_RUN = 180                 # minutes: an appointment further from a school run than this can't be in its way
DRIVE_ROUND = 15               # minutes: drive blocks are rounded up to whole quarter hours (Dane, Nov 9)
ONLINE = "online"              # what place() says for a video or phone event: no drive

# A block on Gmail, named for the event it is for (Dane, Dec 2).
TITLES = {ATTEND: "{}", KIDS: "Watching kids ({})", MAYBE: "Maybe busy: {}", DRIVE_THERE: "Drive to {}",
          DRIVE_BACK: "Drive back from {}", SCHOOL_DROP: "School drop-off", SCHOOL_PICK: "School pickup"}
# How every block read before; one for a private event, or one with no name, still does.
PLAIN_TITLES = {ATTEND: "Busy (family)", KIDS: "Busy (watching kids)", MAYBE: "Maybe busy (family)",
                DRIVE_THERE: "Busy (drive there)", DRIVE_BACK: "Busy (drive back)",
                SCHOOL_DROP: "Busy (school drop-off)", SCHOOL_PICK: "Busy (school pickup)"}
_PT = re.compile(r"PT\b", re.ASCII)   # a title his work holds script widens by half an hour each side
MAX_PLACE = 300
# What a title or a place never takes to Family: a link, an address to write to, a phone number, a long number,
# and a code, by the word before it or by its look (six or more capitals and digits, as a booking's has). After a
# word for a secret and a colon, all goes up to the next comma, dash or bracket, whatever it looks like; with no
# colon, only when a number follows ("PIN 42", never "Code review"), or for a password whatever does.
_SECRET = (r"(?:(?:gate|door|entry|access|alarm|garage|lockbox|security|booking|confirmation|wi-?fi)\s+){0,3}"
           r"(?:(?P<key>pin|(?P<pass>pass(?:code|word|phrase))|pwd?|(?<!dress )codes?|combo|combination)|conf|confirmation|ref|reference)")
# A lock, a way in or a login, whose word stays and whose number goes, whatever it turns out to be ("Gate: 1234"):
# three digits or more, never a time or "Gate 12"; after a colon, anything with two digits. For a network, a pass or
# a login, whatever word follows the colon goes, or one of letters and digits with no colon.
_LOCK = (r"\b(?P<lock>(?P<net>wi-?fi|pass|log-?in)|(?:(?:lock|key|call)[ -]?box|key[ -]?(?:safe|pad|code)|(?:pad)?lock|gate|door"
         r"|garage|entry|entrance|access|alarm|buzzer|buzz|intercom|locker|safe|key|otp|[2m]fa|ssn|social security)s?)"
         r"(?:\s+(?:is|no|number|num)\b\.?)?")
_KEPT_BACK = re.compile("|".join((
    rf"(?i:\b{_SECRET}(?:\b|(?=\d))(?:\s+(?:no|number|num|code)\b\.?)?"
    r"(?:\s*[:=#\uff1a][\s,:#]*|\s+is\s+|(?(key)[\s.\u2013\u2014-]*(?=[\w-]*\d)|(?!))"
    r"|(?(pass)\s+(?!(?:reset|change|manager|help)\b)(?=\w)|(?!)))"
    r"(?:(?!\s[-/]\s)[^,;|()\[\]\u2013\u2014])*)",
    rf"(?i:{_LOCK}(?:[\s#*\u2013\u2014-]*\d(?:[.-]?\d){{2,9}}(?:\s(?:(?:and|or|&|/)\s)?\d{{2,6}})*[#*]?(?![\w:/]|[.-]\d|\s*[ap]\.?m\b)"
    r"|\s*[:=\uff1a][\s#*]*(?!\d{1,2}(?::?\d\d)?\s*[ap]\.?m\b|\d+(?:st|nd|rd|th)\b)(?:(?(net)[^\s,;|()\[\]]+(?:\s*/\s*[^\s,;|()\[\]]+)*|(?!))"
    r"|(?=[\w-]*\d[\w-]*\d)[\w-]{3,}(?:\s\d{2,4})*[#*]?(?![\w:]))"
    r"|(?(net)\s+(?!\d+\s*[ap]m\b)(?=[\w-]*[a-z])(?=[\w-]*\d)[\w-]{4,}|(?!))))",
    r"(?i:\b[a-z][a-z0-9+.-]*://\S*|\bwww\.\S+|\btel:\S+|\S+@\S+|\b[\w.-]+\.(?:com|org|net|gov|edu|io|us|me|co)\b(?:/\S*)?)",
    r"(?<![\w-])\+?(?:1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?![\w-])|(?<![\w-])\d{3}[.-]\d{4}(?![\w-])",
    r"(?i:\b(?:pin|passcode|password|pw|code|conf|confirmation|booking|reservation|locator|ref|reference|acct|account"
    r"|order|ticket|(?:meeting|member|webinar|patient) id)\b)(?:[:#][\s,]*|[\s.]|(?i:no|number|num|code|ref|id|is)\b)*"
    r"(?:(?=[\w-]*\d)[\w-]{3,}(?:[ .]\d{3,})*|[A-Z]{5,8}\b)",
    r"(?<![\w-])#?(?:\d{7,}|\d(?:[\s.]?\d){9,}|(?=\w*\d)(?=\w*[A-Z])[A-Z0-9]{6,})(?![\w-])")))
_EMPTIED = re.compile(r"[(\[][\s,;:.#-]*[)\]]")
_ENDS = re.compile(r"^[\s:;|#/\u2013\u2014-]+(?!\d)|[\s:;|#/\u2013\u2014-]+$")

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
    copies: frozenset[str] = frozenset()           # Family resources kept as copies though someone typed them (ext_id)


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
    # One found in his mail that he has since put on his own calendar too is that event: once, drives and all. One
    # Google made gets no drives (_goes), so beside it this App's own keeps its drives, and gives way on Family alone.
    visits = [x for x in world.personal if _timed(x) and not _noted(x) and _for_family(x)
              and x.partstat.upper() not in _NOT_GOING and not family_copy._is_flight(x.occurrence())]
    own = [x for x in visits if not x.transparent]
    personal = [s for s in sorted(world.personal, key=_src_order) if not _same_visit(s, own, "", his=True)]
    family = sorted(world.family, key=_src_order)
    issues = _Issues(out, world.now, zone)

    trip_days = _copies(out, personal, family, world, zone, visits)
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

NOTE_NEAR = timedelta(minutes=15)      # as mail_dates.py tells a date from his mail from what is there already
_OFF = frozenset({"outOfOffice", google_cal.DAY_OFF})      # what says an all-day event is a day he is off or away


def _copies(out: Plan, personal: list[Src], family: list[Src], world: World, zone: ZoneInfo,
            visits: list[Src]) -> set[date]:
    """Family copies (when his name is set) and the days he's away. Trips are worked out even with
    copies off: they still keep school runs and local drives off those days (rule 6). A copy inside a
    trip is planned only when it is already on Family (its want key or copy key in `kept`); so is one of an
    event over already."""
    cfg, kept = world.cfg, world.kept
    sources = [s for s in personal if not s.ours and not s.cancelled and not s.free
               and s.partstat.upper() not in _NOT_GOING]
    by_copy = {family_copy._key(s.occurrence()): s for s in sources}
    # A flight he marked private is left out of its trip's words. One Google made stays: that mark isn't his word
    # (Src.found), and the family needs the trip.
    said = [o for s in sources for o in (s.occurrence(),) if not (
        s.marked and not s.found and family_copy._is_flight(o))]
    listed = family_copy.plan(said, cfg.name or "x", cfg.tz)
    trips = {k for k, fw in listed.items() if fw.word == family_copy.TRIP}
    away = {listed[k].start + timedelta(days=n) for k in trips for n in range((listed[k].end - listed[k].start).days)}
    if not cfg.name:
        return away
    theirs = _on_family(family, world.copies)
    typed = [s for s in family if _timed(s) and s.ext_id not in world.copies]
    said_at: dict[tuple, str] = {}
    # A trip first, then what is on Family already (the old copier's too, by its own key), so of two alike that stays.
    for copy_key in sorted(by_copy, key=lambda c: (
            c not in trips, want_key(COPY, by_copy[c].key) not in kept, c not in kept, c)):
        src, fw = by_copy[copy_key], listed.get(copy_key)
        role = TRIP if copy_key in trips else COPY
        key = want_key(role, src.key)
        what = fw if role == TRIP else src
        all_day = not isinstance(what.start, datetime)
        start, end = (what.start, what.end) if all_day else (_utc(what.start, zone), _utc(what.end, zone))
        if role == COPY:
            there = key in kept or copy_key in kept
            over = end <= (_local(world.now, zone).date() if all_day else _utc(world.now, zone))
            if not there and (over or _local_day(src.start, zone) in away):
                continue
            if not _for_family(src) or _has(theirs, src, cfg.name) or _same_visit(
                    src, typed, cfg.name) or _same_visit(src, visits, "", his=True):
                continue
        title, where, private = _copy_words(src, role, fw.title if fw else _fixed(src, cfg.name), cfg.name)
        if said_at.setdefault((title.casefold(), start, end), key) != key:
            continue                # the same thing twice on his own calendar is once on Family
        if fw:
            out.old_words[key] = fw.title
        out.wants[key] = Want(FAMILY, key, role, title, start, end, all_day, src.key, _day(start, zone),
                              location=where, private=private, free=False)
    return away


def _for_family(src: Src) -> bool:
    """Whether this event of his goes on Family (the owner, Nov 24 and Dec 2): a timed one he shows as busy, his own
    or an invitation he accepted; an all-day one only when something says he is off or away: Google's out of office,
    or the mark on one he asked for as a day off. Never told by its title, length or place. The caller has left out
    what is shown free, declined or not answered."""
    if not family_copy.is_gmail(src.occurrence()):
        return False
    if src.all_day:
        return src.kind in _OFF and not _invited(src)
    return _timed(src) and (not _invited(src) or src.partstat.upper() == "ACCEPTED")


def _invited(src: Src) -> bool:
    """Someone else's invitation: its words are theirs, so none of them go on Family (family_copy.word_for)."""
    return not family_copy._his(src.occurrence())


def _on_family(family: list[Src], copies: frozenset[str]) -> dict[object, list[Src]]:
    """What the family put on Family themselves, by when each starts: a moment, or a date when it is all day."""
    out: dict[object, list[Src]] = {}
    for s in family:
        if not s.ours and not s.cancelled and s.ext_id not in copies:
            out.setdefault(_utc(s.start, _UTC) if isinstance(s.start, datetime) else s.start, []).append(s)
    return out


def _ends_with(a: Src, b: Src) -> bool:
    return a.all_day == b.all_day and (a.end == b.end if a.all_day else _utc(a.end, _UTC) == _utc(b.end, _UTC))


def _has(theirs: dict[object, list[Src]], src: Src, name: str) -> bool:
    """Whether Family already has this: an event of the family's own starting then that carries his name, with all
    the words of one in the other ("Alex PT" for "PT with Sam"); or, with no name on it, ending then too, in just
    the same words. Anything less may be someone else's: it is copied, since twice is better than missing."""
    his = family_copy._words(src.title, name)
    for x in theirs.get(_utc(src.start, _UTC) if isinstance(src.start, datetime) else src.start, ()):
        got = family_copy._words(x.title, name)
        if his and got and (his == got and _ends_with(x, src) or _named(x.title, name) and (his <= got or got <= his)):
            return True
    return False


def _noted(src: Src) -> bool:
    """A date this App found in his mail and put on his Gmail (mail_dates.py)."""
    return src.kind == google_cal.NOTE_MARK["harness"]


def _same_visit(src: Src, others: list[Src], name: str, *, his: bool = False) -> bool:
    """Whether one of these is the appointment this date from his mail is for, whose title is the sender's words, so
    rarely his. One of his (on his own calendar, or with his name in it) that starts then, or within a quarter of an
    hour with all the words of one in the other. Else one on Family at just its times that says no more than it does:
    "Dentist" for "Appt: Dentist, Dr Reed", never "Robin dentist"."""
    if not _noted(src) or not _timed(src):
        return False
    mine = family_copy._words(src.title, name) - {"appt", "appointment"}
    for x in others:
        apart = abs(_utc(x.start, _UTC) - _utc(src.start, _UTC))
        got = family_copy._words(x.title, name) - {"appt", "appointment"}
        if his or _named(x.title, name):
            if not apart or apart <= NOTE_NEAR and mine and got and (mine <= got or got <= mine):
                return True
        elif not apart and _ends_with(x, src) and got and got <= mine:
            return True
    return False


def _named(title: str, name: str) -> bool:
    return set(re.findall(r"\w+", name.casefold())) <= set(re.findall(r"\w+", title.casefold()))


def _fixed(src: Src, name: str) -> str:
    """The words for one found in his mail that no listed word fits: a flight's city and number, else only busy."""
    flight = family_copy._is_flight(src.occurrence()) and family_copy._FLIGHT.match(src.title)
    return f"{name} - Flight to {flight.group(1)} ({flight.group(2)})" if flight else f"{name} busy"


def _copy_words(src: Src, role: str, fixed: str, name: str) -> tuple[str, str, bool]:
    """(title, place, shows no name) of his event's copy on Family (the owner's decision of Dec 2). One he marked
    private says only whose it is, and so does someone else's invitation. A trip keeps its own words, and so does one
    found in his mail, whose title is the sender's; the private mark on one Google made isn't his (Src.found)."""
    if src.marked and not src.found or _invited(src):
        return f"{name} busy", "", True
    whole = src.title if len(src.title) < ical.MAX_SUMMARY else src.title.rsplit(" ", 1)[0]    # cut in a word
    said = "" if src.mail or role == TRIP else _shared(whole)
    if said in ("", "(no title)"):
        return fixed, "", True
    return said if _named(said, name) else f"{name} - {said}", _place(src, _shared), False


def _shared(text: str) -> str:
    """Tidied, without what never goes to Family (_KEPT_BACK), nor the brackets, commas or dashes that held it."""
    text = _tidy(text)
    if len(text) > 2 * MAX_PLACE:              # cut before it is searched: a long one took seconds
        text = text[:2 * MAX_PLACE].rsplit(" ", 1)[0]
    left = _EMPTIED.sub(" ", _KEPT_BACK.sub(lambda m: f"{m['lock'] or ''} ", text))
    left = re.sub(r"\s+(?=[)\]])", "", left)
    left = re.sub(r"(\s[/|\u2013\u2014-])(?:\s+[/|\u2013\u2014-])+(?=\s)", r"\1", left)
    parts = (_ENDS.sub("", p).strip() for p in _tidy(left).split(","))
    return ", ".join(p for p in parts if p)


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
            if span is None:
                continue
            _block(out, src, KIDS if cls == CLS_KIDS else MAYBE, "", span[0], span[1], day)
            if cls == CLS_UNKNOWN:
                issues.add(UNCLASSIFIED, src, f"{_name(src)} on {_at(src.start, zone)} isn't sorted yet, "
                                              "so it shows as maybe busy.")


def _tidy(text: str) -> str:
    """On one line, single spaces, with nothing unseen in it but what joins an emoji."""
    seen = (c for c in " ".join(text.split()) if c == "\u200d" or unicodedata.category(c) not in ("Cc", "Cf", "Cs"))
    return " ".join(unicodedata.normalize("NFC", "".join(seen)).split())


def _place(src: Src, clean: Callable[[str], str] = _tidy) -> str:
    """Its place on one line."""
    lines = (x.strip(" ,") for x in src.location.splitlines())
    return clean(", ".join(x for x in lines if x))[:MAX_PLACE].strip()


def _block(out: Plan, src: Src, role: str, leg: str, start: datetime, end: datetime, day: str) -> None:
    """A block on Gmail named for this event, with its place when it is over the event itself. A private event's
    says only what it always did, and is marked private."""
    key, name, free = want_key(role, src.key, leg), _tidy(src.title), role == MAYBE
    if src.private or name in ("", "(no title)"):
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
        self.out.issues[key] = Issue(key, RUN_OFF, (
            f"I left one school run off your calendar: the {what[run.kind]} for {_name(run.src)} on "
            f"{self.at(run.start)}. It's too close to the {what[first.kind]} for {_name(first.src)} at "
            f"{_clock(first.start, self.zone)}: the drive between them takes {math.ceil(need)} minutes, and there "
            f"{_minutes_between(gap)}."),
            _aware(self.now, self.zone))


def _src_order(src: Src):
    return (src.key, _utc(src.start, _UTC), _utc(src.end, _UTC), src.title, src.location, src.ext_id)


def _timed(src: Src) -> bool:
    """A timed, busy event that is not one of ours and not cancelled."""
    return (not src.ours and not src.cancelled and not src.free and not src.all_day
            and isinstance(src.start, datetime) and _after_utc(src.end, src.start))


def _goes(src: Src) -> bool:
    """His own in-person event: timed, busy, his or answered yes, with a place that isn't a call. Never one shown as
    free, a flight Google made included: no drives to airports."""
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


def _local_day(when, zone: ZoneInfo) -> date:
    return _local(when, zone).date() if isinstance(when, datetime) else when


def _day(when, zone: ZoneInfo) -> str:
    return _local_day(when, zone).isoformat()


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

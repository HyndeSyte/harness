"""Keeping Family true to his Gmail calendar, with no model.

After each read of his calendars, plain code works out which Gmail events belong on
Family, then adds, moves and removes its own copies to match. His first name in the
add-on's settings turns this on; adds must also be on, and /stop stops it.

Which events, and what Family gets (0.25.0, the second version of the copy rule):

  * Fixed words, no tap: a timed event he's away or occupied for goes on as "Name away" (its
    location is a street address that isn't home), "Name - appointment" (a word from the
    appointment list in its title) or "Name busy" (a word from the busy list), in that order of
    precedence. An all-day event goes on as "Name away" only with a word from the all-day list,
    marked free or not. A NEGATIVE word (copy_words.py) keeps an all-day title off. Only the feed's own
    signals decide: the title, LOCATION, the guest list and his PARTSTAT (only what he made or
    accepted counts), CLASS, TRANSP (a timed free event is skipped) and the times. Each occurrence
    of a series is judged on its own, keyed by uid and recurrence id. The lists are data.
  * Private (any CLASS but PUBLIC): only ever "Name busy", never a card; checked again at his tap
    and just before each write.
  * His real title and place, by his tap: once a fixed-words copy is on Family, he gets a card in his
    private chat showing exactly the text it would write, for that event or a whole series. His
    answer covers occurrences that show that same text; one whose title or place differs gets its
    own card. Until he taps, and after Keep, the fixed words stay.
  * The first run, and any change to the word lists, posts one card listing the new copies over the
    next 14 days, and no new copy is written until his Go ahead on that very list and those lists.
    Copies already there are followed meanwhile (moves, retitles after a change, cancellations), and
    only new copies count toward the per-read and daily limits. A copy keeps its words until its
    Gmail event changes in title, time, place or class (source_basis), so an update brings no burst
    of alerts to family phones.

What keeps that safe without a tap:

  * The fixed words carry no text from Gmail, so private text and an outsider's wording
    can't get there without his tap, and a wrong guess only blocks an hour.
  * It changes only its own copies, and copies he made by hand that it took over. Those
    must carry his name, since Family holds everyone's events. A copy someone has since
    edited is left alone for good.
  * Nothing is removed, or taken as removed, on one read. It takes two good reads in a
    row. Many going at once is held back for a while as a sign the read is wrong, and the
    hold ends, since visits that really ended have to come off. His own copies stay while
    the Gmail read looks odd: a harness copy comes back by itself, and his can't.
  * If Gmail or Family can't be read, nothing happens.

A copy removed from Family, with its source still on Gmail, stays removed. Two removed
of a kind and it stops copying that kind.

This is separate from family_add: the bake-in count and record there are about adds he
asks for, and nothing here counts toward them or changes them.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from . import caldav, calendar_feed, choices, copy_words, drive, google_cal, ical, render
from .ledger import Ledger, iso

log = logging.getLogger("harness.family_copy")

AHEAD_DAYS = 60                # read this far, so a move is followed, not taken for a cancel
MAX_HOURS = 8                  # longer than this isn't an appointment
MAX_WRITES_PER_DAY = 12
MAX_WRITES_PER_READ = 3        # so a change of rules reaches family phones a few at a time
MAX_APPROVED_PER_READ = 12     # new copies his Go ahead listed, by name: not starved by the few (round 2)
MAX_REMOVALS_AT_ONCE = 3
MAX_CHANGES_AT_ONCE = 10       # moves and retitles of copies already on Family in one read (round 2)
MAX_FAILED_WRITES = 3          # in one read, before it stops trying until the next
READS_BEFORE_REMOVING = 2
STOP_AFTER_REMOVED = 2
HOLD_READS = 6                 # three hours: long enough for a bad read to pass, then it's real
GIVE_UP_READS = 12             # six hours of a copy being there but not listed
CONFIRM_AFTER = timedelta(minutes=2)   # the second look before a removal, not the next usual read


HOLD = "family_copy_hold:"     # meta, per copy: a read showing these old times is from before his change
HOLD_FOR = timedelta(hours=3)


def hold(ledger: Ledger, key: str, start: str = "", end: str = "", *, gone: bool = False,
         db=None) -> None:
    """A copy moved with its Gmail event, or put back with it, in a change he asked for
    (calendar_change.py). A read taken before that change still shows the times it had, or no
    event at all, and mustn't undo it: until a read shows the copy as written, or three hours
    pass, those times, every one it has had in that while, and "gone" are a read from before."""
    try:
        d = json.loads(ledger.get_meta(HOLD + key) or "{}")
        times = [list(t) for t in d.get("times", []) if isinstance(t, list) and len(t) == 2]
    except (ValueError, TypeError, AttributeError):
        d, times = {}, []
    if start and end and [start, end] not in times:
        times.append([start, end])
    ledger.set_meta(HOLD + key, json.dumps({"times": times[-8:], "gone": bool(gone or d.get("gone")),
                                            "until": iso(ledger.now() + HOLD_FOR)}), db)


def confirm_soon(ledger: Ledger, table: str, calendar) -> None:
    """A few removals waiting on their second look get it in minutes. Many at once wait for the
    usual reads: that's the guard against a bad read, and it's meant to take hours."""
    n = ledger.db.execute(f"SELECT COUNT(*) FROM {table} WHERE state='live' AND missing=1").fetchone()[0]
    if 0 < n <= MAX_REMOVALS_AT_ONCE:
        calendar.read_soon(CONFIRM_AFTER)
SLOP = timedelta(minutes=30)   # travel time makes the two calendars differ a little
PROBLEM = "family_copy_problem"
READ_SIZE = "family_copy_read_size"
THIN_READS = "family_copy_thin_reads"
REVIVED = "family_copy_revived_074"      # a new name gives them one more try after this update
REVIVE_TRIES = "family_copy_revive_tries_074"
TRIP = "trip"                  # an all-day one: "Name away"
APPOINTMENT, AWAY, BUSY = "appointment", "away", "busy"
# meta: the word lists' digest he gave his Go ahead for, the one last asked about, and his answer.
PLAN = "family_copy_plan"
PREVIEW_DAYS = 14
NOT_NOW_FOR = timedelta(days=7)
WAITING = ("Copies from Gmail: waiting for your Go ahead on the card listing what would change, so "
           "nothing changed.")
# meta, per copy: what its Gmail event looked like (title, place, times, class) and which tier it was
# written in, when it was last written. A copy is retitled only once that changes.
BASIS = "family_copy_src:"       # source_basis (round 1 of review: the source alone, not the tier)
# meta: many changes to copies already on Family in one read, held for his answer (round 2 of review).
BULK = "family_copy_bulk"
BULK_ASK_AGAIN = timedelta(hours=6)    # a different held set gets a new card no sooner than this
BULK_TTL_S = 24 * 3600                 # the same held set is asked again after this
BULK_EXAMPLES = 3
# meta, per Gmail event or repeating series: his answer on its real-title card.
REAL = "family_copy_real:"
ASK_AHEAD = timedelta(days=14)
MAX_ASKS_PER_READ = 2
MAX_ASKS_PER_DAY = 3           # new real-title cards a day (round 2 of review)
MAX_OPEN_ASKS = 5
MIN_TTL_S = 3600
MAX_TTL_S = 14 * 24 * 3600
MAX_PLACE = 40
CAPPED = ("Copies from Gmail: today's limit of changes is reached, so some wait for tomorrow and "
          "may be wrong until then.")
_WHY = {"edited": "changed on Family", "changed": "changed on Family",
        "not listed": "Family's list leaves it out", "gone": "no longer on Family",
        "off": "its time doesn't match Gmail", "earlier": "stopped following earlier"}

# The first picker's skip words. family_gmail.py still requires one in every title it writes on Gmail;
# since 0.25.0 what keeps a block from coming back is its id (google_cal.made_here) and _HARD below.
_SKIP = re.compile(r"\b(busy|call|session|meeting|flight|stay|reservation|drive|transit|uber|lyft"
                   r"|deadline|checkpoint|task|reminder|onboarding|keynote|webinar|reception"
                   r"|interview|standup|sync)\b", re.I)
_STAY = re.compile(r"stay at\b(?! home\b)", re.I)
# 0.25.0: never copied, whatever else the title says: holds and blocks (Harness's own carry "busy") and
# the legs of getting somewhere.
_HARD = re.compile(r"\b(busy|flight|drive|transit|uber|lyft)\b", re.I)
# Skipped unless a word from the appointment list is there too ("Therapy session" goes on) or the
# event is at a street address away from home.
_SOFT = re.compile(r"\b(call|session|meeting|stay|reservation|deadline|checkpoint|task|reminder"
                   r"|onboarding|keynote|webinar|reception|interview|standup|sync)\b", re.I)
_DEFAULT_WORDS = copy_words.compile_words(copy_words.DEFAULTS)
_NAME = re.compile(r"[^\W\d_]+(?:[ '-][^\W\d_]+){0,3}")
_STOP = frozenset({"with", "and", "the", "at", "to", "for", "from", "of", "in", "on", "my"})


def name_from_options(data_dir: str) -> str:
    """The setting, read each time. Anything but a plain name leaves copying off, since
    it goes in every title."""
    try:
        with open(os.path.join(data_dir, "options.json"), encoding="utf-8") as f:
            value = json.load(f).get("family_copy_name", "")
    except (OSError, ValueError, AttributeError):
        return ""
    value = value.strip() if isinstance(value, str) else ""
    return value if _NAME.fullmatch(value) else ""


def is_gmail(occ: ical.Occurrence) -> bool:
    """Google names a primary calendar's feed by its address (ical.py)."""
    return occ.calendar.casefold().endswith("@gmail.com")


def word_for(occ: ical.Occurrence, words: copy_words.Words | None = None, home: str = "") -> str | None:
    """What kind of copy this is (APPOINTMENT, AWAY, BUSY or TRIP), or None when it isn't one.
    Only signals the secret iCal feed really carries: the title, LOCATION, his ATTENDEE and
    ORGANIZER lines, CLASS (which decides the words, not this), TRANSP, the times and whether it's
    all day. Each occurrence of a repeating event is judged on its own, an exception by its own
    title and place.

    Round 1 of review: only an event he made or accepted counts (_his); an all-day title with a
    NEGATIVE word never counts (round 2: only all-day ones); away (a street address) beats
    appointment, which beats busy; and an all-day
    event with an all-day word counts even when it's marked free, since Google marks every all-day
    event free unless told otherwise. A timed one marked free still doesn't."""
    words = words or _DEFAULT_WORDS
    if not is_gmail(occ) or not _his(occ):
        return None
    if google_cal.made_here(occ.uid.removesuffix("@google.com"), occ.summary, occ.transparent):
        return None                    # a block Harness wrote there from Family: never copied back
    title = occ.summary
    if occ.all_day:
        # Round 2 of review: the negative words are only for the all-day words ("PTO planning", "Holiday
        # party", "Trip budget"), never for appointment words ("Dentist call" is an appointment).
        if _HARD.search(title) or copy_words.NEGATIVES.search(title):
            return None
        if _STAY.match(title) or (words.all_day is not None and words.all_day.search(title)):
            return TRIP
        return None
    if occ.transparent or occ.end - occ.start > timedelta(hours=MAX_HOURS) or _HARD.search(title):
        return None
    if away_from_home(occ.location, home):
        return AWAY
    if words.appointment is not None and words.appointment.search(title):
        return APPOINTMENT
    if _SOFT.search(title):
        return None
    if "☕" in title or (words.busy is not None and words.busy.search(title)):
        return BUSY
    return None


def _his(occ: ical.Occurrence) -> bool:
    """Round 2 of review: his only when he's its ORGANIZER, or it has no ORGANIZER and no ATTENDEE at
    all (one he made alone). Another organizer's counts only when his own PARTSTAT says ACCEPTED, so
    an invitation with its guest list left out is skipped, and so is one with a guest list but no
    organizer. His DECLINED wins over everything. Anyone can put an invitation on his calendar."""
    me = occ.calendar.casefold()
    if occ.partstat == "DECLINED":
        return False
    if occ.organizer == me:
        return True
    if not occ.organizer:
        return not occ.attendees
    return bool(occ.attendees) and occ.partstat == "ACCEPTED"


def away_from_home(location: str, home: str) -> bool:
    """A street address that isn't home: not a link, a room, "phone" or "Telehealth"."""
    place = (location or "").strip()
    if not place or drive.is_online(place) or not drive.street_address(place):
        return False
    return not (home and drive.same_place(place, home))


def fixed_title(word: str, name: str, private: bool = False) -> str:
    """A private event is only ever "Name busy": "appointment" or "away" would say what kind it is."""
    if private:
        return f"{name} busy"
    return {APPOINTMENT: f"{name} - appointment", BUSY: f"{name} busy"}.get(word, f"{name} away")


def real_title(occ: ical.Occurrence, name: str) -> str:
    """His own title, and the place unless it's a link. Only ever written after his tap, and exactly
    as his card showed it: cut here, never later, so what the card says is what Family gets."""
    place = " ".join((occ.location or "").split())
    if "://" in place or place.casefold().startswith("www."):
        place = ""
    if len(place) > MAX_PLACE:
        place = place[:MAX_PLACE - 1].rstrip(" ,") + "…"
    title = f"{name} - {' '.join(occ.summary.split())}" + (f" ({place})" if place else "")
    if len(title) > ical.MAX_SUMMARY:
        title = title[:ical.MAX_SUMMARY - 1].rstrip(" ,(") + "…"
    return title


def series_of(occ: ical.Occurrence) -> str:
    """One answer covers an event, or every day of a repeating series: its uid."""
    return hashlib.sha256(f"series|{occ.uid or occ.summary}".encode()).hexdigest()[:24]


def source_text(occ: ical.Occurrence) -> str:
    """The Gmail event's whole title and place, as the feed has them: not cut to the 80 characters the
    card and Family show (round 2 of review), so two texts that differ only past the cut differ here."""
    return hashlib.sha256(json.dumps([occ.full_summary or occ.summary, occ.location or ""]).encode()).hexdigest()


def ask_key(series: str, text: str) -> str:
    """His answer is for this series with this exact source text (source_text): the whole title and
    place, not the display. An occurrence whose title or place differs at all isn't covered and gets
    its own card."""
    return hashlib.sha256(f"ask|{series}|{text}".encode()).hexdigest()[:24]


def source_basis(occ: ical.Occurrence) -> str:
    """The Gmail event as a copy follows it: title, time, place and class. Not its description or
    Google's own stamps, which don't change what Family shows."""
    title = occ.full_summary or occ.summary         # whole, so a change past the 80th character is one too
    text = "|".join((" ".join(title.split()), " ".join((occ.location or "").split()), _text(occ.start),
                     _text(occ.end), "private" if occ.private else ""))
    return hashlib.sha256(text.encode()).hexdigest()[:24]


@dataclass(frozen=True)
class Want:
    key: str
    word: str
    title: str
    start: datetime | date
    end: datetime | date
    quiet: bool = False        # during a trip: followed if already there, never added
    fixed: str = ""            # the fixed words
    real: str = ""             # his own title and place, offered on a card ("" for a Private event)
    series: str = ""           # what his answer on that card covers (series_of)
    basis: str = ""            # the Gmail event as it is now (source_basis)
    source: str = ""           # the Gmail event's title, for his card only
    repeats: bool = False
    private: bool = False      # CLASS other than PUBLIC: "Name busy" only, never a card
    ask: str = ""              # ask_key: his answer for this series and this exact text


def _key(occ: ical.Occurrence) -> str:
    """A moved event keeps its uid, so it keeps its copy."""
    return hashlib.sha256(f"{occ.uid}|{occ.instance}".encode()).hexdigest()[:32]


def _uid(key: str) -> str:
    return "hx-" + hashlib.sha256(f"family_copy:{key}".encode()).hexdigest()[:32]


def _first_day(when, tz: ZoneInfo) -> date:
    return when.astimezone(tz).date() if isinstance(when, datetime) else when


def _last_day(occ: ical.Occurrence, tz: ZoneInfo) -> date:
    if isinstance(occ.end, datetime):
        return occ.end.astimezone(tz).date()
    return occ.end - timedelta(days=1)


def plan(occurrences: list[ical.Occurrence], name: str, tz: str,
         words: copy_words.Words | None = None, home: str = "",
         real: frozenset = frozenset()) -> dict[str, Want]:
    """What Family should hold, from Gmail alone. Every title is built here. `real`: the ask_keys he
    said Show it for: a series showing exactly that text."""
    local = ZoneInfo(tz)
    picked = [(o, word_for(o, words, home)) for o in occurrences if is_gmail(o)]
    out: dict[str, Want] = {}
    away: list[tuple[date, date]] = []
    for o, word in picked:
        if word == TRIP:
            first, last = _first_day(o.start, local), _last_day(o, local)
            away.append((first, max(first, last)))
    for o, word in picked:
        if word is None:
            continue
        if word == TRIP:
            first = _first_day(o.start, local)
            start, end = first, max(first, _last_day(o, local)) + timedelta(days=1)
            quiet = False
        else:
            start, end = o.start, o.end
            day = _first_day(o.start, local)
            quiet = any(first <= day <= last for first, last in away)   # the trip's block says it
        fixed = fixed_title(word, name, o.private)
        mine = "" if o.private else real_title(o, name)
        series = series_of(o)
        ask = ask_key(series, source_text(o)) if mine else ""
        shown = mine if ask and ask in real else fixed
        out[_key(o)] = Want(_key(o), word, shown, start, end, quiet, fixed, mine, series,
                            source_basis(o), o.summary, bool(o.instance), o.private, ask)
    return out


def _words(title: str, name: str) -> set[str]:
    drop = _STOP | set(re.findall(r"\w+", name.casefold()))
    return {w for w in re.findall(r"\w+", title.casefold()) if len(w) > 1 and w not in drop}


def _same(a, b) -> bool:
    """Times compare as moments, and a date never equals a time."""
    return isinstance(a, datetime) == isinstance(b, datetime) and a == b


def match_on_family(want: Want, source_title: str, family: list[caldav.Item],
                    name: str) -> caldav.Item | None:
    """What he already has for this, if anything. It must carry his name: Family holds
    everyone's events, and "Mom - Doctor" at the same hour isn't his. Then the same time,
    give or take the drive, and a word in common; for a trip, an all-day block."""
    words = _words(f"{want.title} {source_title}", name)
    who = set(re.findall(r"\w+", name.casefold()))
    for item in family:
        f = item.occ
        if not who & set(re.findall(r"\w+", f.summary.casefold())):
            continue
        if want.word == TRIP:
            if f.all_day and f.start < want.end and f.end > want.start:
                return item
        elif not f.all_day and f.start < want.end + SLOP and f.end > want.start - SLOP \
                and words & _words(f.summary, name):
            return item
    return None


class FamilyCopy:
    def __init__(self, ledger: Ledger, family_add, calendar, *, name_fn=lambda: "", tz: str,
                 home_fn=lambda: ""):
        self.ledger = ledger
        self.home_fn = home_fn             # his home's street address or "lat, lon" (an away copy isn't home)
        self.chat_id: int | None = None    # his private chat, for the cards (the controller sets it)
        self.writes = self.read_start = 0
        self.fa = family_add
        self.client = family_add.client
        self.calendar = calendar
        self.name_fn = name_fn             # the setting's first name; none means this is off
        self.tz = tz
        self._seen: int | None = None      # the calendar read last looked at
        self.bases: dict[str, str] = {}    # source_basis of each Gmail event in the last read, by copy key

    def name(self) -> str:
        return (self.name_fn() or "").strip()

    # -- what he sees ----------------------------------------------------------------
    def status_line(self) -> str:
        if not self.name():
            return "Copies from Gmail: off, no first name in Harness's settings."
        feeds = self.calendar.snapshot.feeds.values()
        if not self.calendar.configured or (feeds and not self._gmail_feeds()):
            return ("Copies from Gmail: waiting. Enter your Gmail calendar's secret iCal address "
                    "on the Harness page.")
        n = self.ledger.db.execute("SELECT COUNT(*) FROM family_copies WHERE state='live'"
                                   ).fetchone()[0]
        line = f"Copies from Gmail: on, {n} on Family now"
        words = copy_words.load(self.ledger)
        if words is None:
            return f"Copies from Gmail: no new copies, the stored word lists couldn't be read, {n} on Family now"
        if self._plan().get("approved") != words.digest:
            line = (f"Copies from Gmail: waiting for your Go ahead on the list card, {n} on Family now"
                    if self._plan().get("said") != "not_now" else
                    f"Copies from Gmail: not started, you said Not now on the list card, {n} on Family now")
        stopped = sorted(self._stopped_words())
        return line + (f". Stopped for {', '.join(stopped)}, after two were removed" if stopped else "")

    def digest_line(self) -> str:
        """Counts, and which were left alone. Silent when nothing changed and nothing is wrong."""
        since = self.ledger.meta_time("last_digest_at")
        parts = []
        for kind, label in (("family_copy_added", "added"), ("family_copy_moved", "moved"),
                            ("family_copy_cancelled", "removed as cancelled"),
                            ("family_copy_removed", "removed by someone, not put back")):
            n = self.ledger.db.execute("SELECT COUNT(*) FROM events WHERE kind=? AND at>=?",
                                       (kind, iso(since) if since else "")).fetchone()[0]
            if n:
                parts.append(f"{n} {label}")
        line = "Copies from Gmail to Family: " + ", ".join(parts) + "." if parts else ""
        problem = self.ledger.get_meta(PROBLEM)
        left = self._left_alone(iso(since) if since else "")
        return " ".join(x for x in (line, left, problem) if x)

    # -- each tick -------------------------------------------------------------------
    def run(self, *, paused: bool) -> None:
        """Only after a new read. A bug here is a record, never a stopped loop."""
        gen = self.calendar.generation
        if gen == self._seen:
            return
        self._seen = gen
        try:
            if paused:
                return
            if self.fa.enabled() and self.name():
                self._sync()
            else:
                self._problem("")          # off: an old problem isn't one any more
        except Exception as e:
            log.warning("family copy failed: %s", type(e).__name__)
            self.ledger.event("family_copy_failed", {"error": type(e).__name__})
            self._problem("Copies from Gmail: something went wrong on the last read, so Family may "
                          "be out of date.")

    def _gmail_feeds(self) -> list:
        return [res for res in self.calendar.snapshot.feeds.values() if res.window is not None
                and res.window.calendar.casefold().endswith("@gmail.com")]

    def _stopped_words(self) -> frozenset[str]:
        return frozenset(r["word"] for r in self.ledger.db.execute(
            "SELECT word FROM family_copies WHERE state='removed' GROUP BY word"
            " HAVING COUNT(*)>=?", (STOP_AFTER_REMOVED,)))

    def _sync(self) -> None:
        feeds = self._gmail_feeds()
        if len(feeds) > 1:                 # which is his? someone else's would go on as his
            self._problem("Copies from Gmail: more than one Gmail calendar is entered, and I "
                          "can't tell which is yours, so nothing changed.")
            return
        if not feeds or feeds[0].ahead is None:
            return                         # not read is not empty
        feed = feeds[0]
        now = self.ledger.now()
        name = self.name()
        day_start, _, _ = calendar_feed.today_bounds(now, self.tz)
        until = day_start + timedelta(days=self.calendar.ahead_days + 1)
        family = self.client.items_between(now - timedelta(days=1), until, self.tz)
        if family is None or (not family.items and any(
                self._moment(self._when(r["end"])) > now for r in self._live())):
            self._problem("Copies from Gmail: couldn't read the Family calendar, so nothing "
                          "changed.")
            return
        self.deleted: set[str] = set()     # his copies removed this read: not there to match
        self._revive(family, now, until)
        self._tell_once(family)
        occ = feed.ahead.occurrences
        words = copy_words.load(self.ledger)
        if words is None:
            # Never the defaults in place of his lists: nothing changes until a good set is sent.
            self._problem(copy_words.NONE_READABLE)
            return
        planned = plan(occ, name, self.tz, words, self._home(), self._shown())
        wants = {k: w for k, w in planned.items() if self._ends(w) > now}
        sources = {_key(o): o.summary for o in occ}
        # Each Gmail event as a copy follows it, so a copy keeps its words until its event changes.
        self.bases = {_key(o): source_basis(o) for o in occ if is_gmail(o)}
        self.writes = self.read_start = self._writes_today()
        self._seed_bases()
        # Round 1 of review: the list card holds back only new copies. Moves, retitles after a change
        # on Gmail, and cancellations of copies already on Family go on while it waits.
        go, gate = self._approved(words, wants, now)
        odd = self._thin(len(occ), len(occ) - len(planned)) or not occ
        if not odd and feed.ahead.unreadable == 0:
            self._let_go(planned)
        problems = [self._follow(wants, family, now, feed.ahead.unreadable == 0, until, odd)]
        problems.append(self._add_new(wants, sources, family.items, name) if go else gate)
        problems.append(words.problem)
        self._ask_real(wants, now)
        self._forget_bases()
        self._problem(next((p for p in problems if p), ""))

    def _home(self) -> str:
        try:
            return (self.home_fn() or "").strip()
        except Exception:
            return ""

    def _thin(self, total: int, rest: int) -> bool:
        """Gmail holds more than what copies, so the rest of it doesn't suddenly halve, and it's
        never empty. That tells a bad read from visits that really ended, which can take many
        copies at once. If it stays that way, that's just what Gmail looks like now."""
        size = int(self.ledger.get_meta(READ_SIZE) or 0)
        reads = int(self.ledger.get_meta(THIN_READS) or 0) + 1
        thin = (total == 0 or rest * 2 < size) and reads < HOLD_READS
        with self.ledger.tx() as db:
            self.ledger.set_meta(THIN_READS, str(reads if thin else 0), db)
            if not thin:
                self.ledger.set_meta(READ_SIZE, str(rest), db)
        return thin

    def _live(self) -> list:
        return self.ledger.db.execute("SELECT * FROM family_copies WHERE state='live'").fetchall()

    def _ends(self, want: Want) -> datetime:
        if isinstance(want.end, datetime):
            return want.end
        return datetime.combine(want.end, datetime.min.time(), tzinfo=ZoneInfo(self.tz))

    def _problem(self, text: str) -> None:
        with self.ledger.tx() as db:
            self.ledger.set_meta(PROBLEM, text, db)

    def _writes_today(self) -> int:
        return self._today("family_copy_added")

    def _today(self, kind: str) -> int:
        """How many of these were recorded since his midnight."""
        local = self.ledger.now().astimezone(ZoneInfo(self.tz))
        midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
        return self.ledger.db.execute(
            "SELECT COUNT(*) FROM events WHERE kind=? AND at>=?",
            (kind, iso(midnight.astimezone(timezone.utc)))).fetchone()[0]

    def _room(self, listed: int = 0) -> bool:
        """Only new copies count and wait (round 1 of review): a move or a removal of one already on
        Family always goes through, since a stale copy is a wrong calendar. Ones his Go ahead listed
        (`listed` of them this read) have their own room and don't take this read's few."""
        return self.writes < MAX_WRITES_PER_DAY and self.writes - self.read_start - listed < MAX_WRITES_PER_READ

    def _listed(self) -> tuple[frozenset, datetime]:
        """The events his Go ahead was for (uid and recurrence id, as copy keys) and the end of the window
        its card showed. Empty when there's none for the word lists in use."""
        d = self._plan()
        words = copy_words.load(self.ledger)
        try:
            until = datetime.fromisoformat(d.get("until") or "")
        except (TypeError, ValueError):
            until = None
        keys = d.get("keys")
        if words is None or d.get("approved") != words.digest or until is None or not isinstance(keys, list):
            return frozenset(), self.ledger.now()
        return frozenset(k for k in keys if isinstance(k, str)), until

    def _capped(self) -> str:
        """Only the day's limit is a problem to tell: a read's few is how it's meant to go."""
        return CAPPED if self.writes >= MAX_WRITES_PER_DAY else ""

    def _when(self, value: str):
        return datetime.fromisoformat(value) if "T" in value else date.fromisoformat(value)

    # -- what's already there ------------------------------------------------------------
    def _follow(self, wants: dict, family: caldav.Read, now: datetime, gmail_clean: bool,
                until: datetime, odd: bool) -> str:
        items = {caldav.href_path(i.href): i for i in family.items}
        by_uid = {i.occ.uid: i for i in family.items}
        held = self._holds(now)
        gone, absent, changes = [], [], []
        problem = ""
        tries = 0
        for row in self._live():
            start, end = self._when(row["start"]), self._when(row["end"])
            if self._moment(end) <= now:
                self._set(row, "done")
                continue
            begins = self._moment(start)
            if begins >= until:
                continue                   # past what was read: unread, not gone
            item = items.get(caldav.href_path(row["href"])) if row["hand"] else by_uid.get(row["uid"])
            want = wants.get(row["key"])
            if item is None:
                absent.append((row, want))
                continue
            if row["hand"]:
                if not _still_seen(row, item):
                    self._leave(row, "edited")     # not what was taken over any more
                    continue
                if row["seen"] == _seen(item.occ):
                    self._update(row, seen=_seen_now(item))    # from before notes were seen
            elif want is not None and self._landed(item.occ, want):
                # Already as it should be: a write whose answer was lost, or a change he asked for.
                if not (_same(want.start, start) and _same(want.end, end)):
                    self._moved(row, row["uid"], want)
                else:
                    if row["missing"]:
                        self._update(row, missing=0)
                    self._set_basis(row["key"], want)
                if row["key"] in held:
                    self._unhold(row["key"])
                continue
            elif not self._as_written(item.occ, row, start, end) or caldav.details(item.data):
                self._leave(row, "edited")         # someone edited it: theirs now
                continue
            stale_times, stale_gone = held.get(row["key"], ((), False))
            if want is None:
                if row["key"] in self.bases and not self._changed(row["key"]):
                    # Its event is still on Gmail, unchanged, and only the words have moved on: it
                    # keeps the words it has until its event changes.
                    if row["missing"]:
                        self._update(row, missing=0)
                    continue
                if gmail_clean and not stale_gone:   # gone in a read from before his Undo: not gone
                    gone.append((row, item))
                continue
            if row["missing"]:
                self._update(row, missing=0)
            if any(_same(want.start, a) and _same(want.end, b) for a, b in stale_times):
                continue                       # a read from before the change he asked for: the next shows it
            # Once begun, a trip's flights have left the read: that's not a change.
            # 0.25.0: and only once its Gmail event's title, time, place or class has changed since it
            # was written, or he tapped Show it for exactly this text, so new words don't rewrite every
            # copy at once.
            changed = self._changed(row["key"])
            retitled = not row["hand"] and want.title != row["title"] and begins > now \
                and (changed or (bool(want.ask) and want.title == want.real))
            # Taken over when Gmail had already moved on: the row can't show that, the event can.
            behind = row["hand"] and _off_time(item, want) and _clearly_same(item, want)
            if retitled or behind or not (_same(want.start, start) and _same(want.end, end)):
                changes.append((row, item, want))
            elif changed and want.title == row["title"]:
                self._set_basis(row["key"], want)      # changed in a way Family doesn't show
        go, held_back = self._bulk(changes, now)
        for row, item, want in go:
            failed = self._move(row, item, want)
            if failed:
                # One copy's trouble shouldn't hold up the rest, but don't hammer iCloud.
                problem = problem or failed
                tries += 1
                if tries >= MAX_FAILED_WRITES:
                    break
        if not problem:
            problem = self._absent(absent, family.unreadable == 0)
            problem = self._cancel(gone, wants, odd) or problem
        return problem or held_back

    def _moment(self, value) -> datetime:
        if isinstance(value, datetime):
            return value
        return datetime.combine(value, datetime.min.time(), tzinfo=ZoneInfo(self.tz))

    def _holds(self, now: datetime) -> dict[str, tuple]:
        """Copies changed with a change he asked for: (the times a read from before may still show,
        whether such a read may show no event). One past its time is let go."""
        out = {}
        for r in self.ledger.db.execute("SELECT key, value FROM meta WHERE substr(key, 1, ?)=?",
                                        (len(HOLD), HOLD)).fetchall():
            try:
                d = json.loads(r["value"])
                if datetime.fromisoformat(d["until"]) > now:
                    out[r["key"][len(HOLD):]] = (tuple((self._when(a), self._when(b)) for a, b in d["times"]),
                                                 bool(d.get("gone")))
                    continue
            except (ValueError, KeyError, TypeError):
                pass
            self._unhold(r["key"][len(HOLD):])
        return out

    def _let_go(self, planned: dict) -> None:
        """A copy taken off with its Gmail event, at his word, waits only while a read may still
        show that event. Once a whole read doesn't, it's an ordinary cancelled copy, so if the
        event comes back, by Undo or by his own hand, the copy comes back with it."""
        for row in self.ledger.db.execute("SELECT * FROM family_copies WHERE state='asked_off'").fetchall():
            if row["key"] not in planned:
                self._set(row, "cancelled")

    def _unhold(self, key: str) -> None:
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=?", (HOLD + key,))

    @staticmethod
    def _landed(occ: ical.Occurrence, want: Want) -> bool:
        return (occ.summary == want.title[:ical.MAX_SUMMARY] and _same(occ.start, want.start)
                and _same(occ.end, want.end))

    @staticmethod
    def _as_written(occ: ical.Occurrence, row, start, end) -> bool:
        # The reader cuts a long title, so compare as much as it keeps.
        return (occ.summary == row["title"][:ical.MAX_SUMMARY] and _same(occ.start, start)
                and _same(occ.end, end))

    def _absent(self, absent: list, family_clean: bool) -> str:
        """Gone from Family. One read can be wrong, and so can many gone at once for a while."""
        if not absent:
            return ""
        if not family_clean:
            return (f"Copies from Gmail: {len(absent)} events aren't in Family's list, but part of "
                    "Family couldn't be read, so I changed nothing.")
        if len(absent) > MAX_REMOVALS_AT_ONCE and min(r["missing"] for r, _ in absent) + 1 < HOLD_READS:
            for row, _ in absent:
                self._update(row, missing=row["missing"] + 1)
            return (f"Copies from Gmail: {len(absent)} events look gone from Family at once. That "
                    "looks like a bad read, so I changed nothing.")
        problem = ""
        for row, want in absent:
            if row["missing"] + 1 < READS_BEFORE_REMOVING:
                self._update(row, missing=row["missing"] + 1)
            elif not row["hand"] and (there := self.client.missing([row["uid"]])) != 1:
                # The read left it out but it's there, or iCloud won't say. In time, if it's
                # there, someone moved it out of what's read: theirs now.
                if there == 0 and row["missing"] + 1 >= GIVE_UP_READS:
                    self._leave(row, "not listed")
                    continue
                self._update(row, missing=row["missing"] + 1)
                problem = ("Copies from Gmail: what Family listed doesn't match what's on it, so "
                           "I changed nothing. I'll try again.")
            elif want is None:
                self._set(row, "cancelled")        # gone on both sides: nothing to learn
            else:
                self._removed(row)
        return problem

    def _cancel(self, gone: list, wants: dict, odd: bool) -> str:
        ready = [(row, item) for row, item in gone if row["missing"] + 1 >= READS_BEFORE_REMOVING]
        for row, _ in gone:
            self._update(row, missing=row["missing"] + 1)
        # A series changed: Gmail still has as many as went. Otherwise many going at once may
        # be a bad read, so wait, and tell him. Visits that really ended stay gone after that.
        if len(ready) > MAX_REMOVALS_AT_ONCE and (odd or len(wants) < len(ready)) \
                and min(row["missing"] for row, _ in ready) + 1 < HOLD_READS:
            return (f"Copies from Gmail: {len(ready)} events look cancelled at once. That looks "
                    "like a bad read, so I left them on Family.")
        problem = ""
        kept = 0
        for row, item in ready:
            if row["hand"] and odd:
                kept += 1      # his own copy can't be rebuilt from a bad read's mistake
                continue
            out = (self.client.remove_hand_copy(item.href, item.etag, item.data) if row["hand"]
                   else self.client.undo(row["uid"], item.etag, item.data))
            if out.kind in ("ok", "gone"):
                self.deleted.add(item.href)
                self._set(row, "cancelled")
                self._log("family_copy_cancelled", row["key"])
            elif out.kind == "changed":
                self._leave(row, "changed")
            else:
                problem = self._write_problem(out)
                break
        if kept and not problem:
            problem = (f"Copies from Gmail: {kept} of your own events on Family look cancelled, but "
                       "your Gmail calendar read oddly, so I left them.")
        return problem

    def _removed(self, row) -> None:
        """Gone from Family with no help from here: taken as his answer, and not put back."""
        if row["hand"]:
            self._set(row, "done")
            self._note(row, "gone")
            return
        self._set(row, "removed")
        self._log("family_copy_removed", row["key"])

    def _move(self, row, item, want: Want) -> str:
        now = self.ledger.now()
        if row["hand"]:
            # Takes over his copy: removed, and ours written in its place.
            out = self.client.remove_hand_copy(item.href, item.etag, item.data)
            if out.kind == "changed":
                self._leave(row, "changed")
                return ""
            if out.kind not in ("ok", "gone"):
                return self._write_problem(out)
            self.deleted.add(item.href)
            etag, data = None, ""
        else:
            etag, data = item.etag, item.data
        uid = _uid(row["key"]) if row["hand"] else row["uid"]
        want = self._checked(row["key"], want)
        out = self.client.put_copy(uid, want.title, want.start, want.end, now, etag=etag, data=data)
        if out.kind == "changed":
            self._leave(row, "changed")
            return ""
        if out.kind != "ok":
            if row["hand"]:
                self._set(row, "lost")     # his copy is gone and ours isn't there: try anew
            return self._write_problem(out)
        self._moved(row, uid, want)
        return ""

    def _moved(self, row, uid: str, want: Want) -> None:
        self._update(row, uid=uid, hand=0, href="", seen="", title=want.title,
                     start=_text(want.start), end=_text(want.end), missing=0)
        self._set_basis(row["key"], want)
        self._log("family_copy_moved", row["key"])

    # -- many changes at once (round 2 of review) ---------------------------------------------
    def _bulk_state(self) -> dict:
        try:
            d = json.loads(self.ledger.get_meta(BULK) or "{}")
        except ValueError:
            d = {}
        return d if isinstance(d, dict) else {}

    def _set_bulk(self, d: dict, db=None) -> None:
        if db is not None:
            self.ledger.set_meta(BULK, json.dumps(d, sort_keys=True), db)
            return
        with self.ledger.tx() as d2:
            self.ledger.set_meta(BULK, json.dumps(d, sort_keys=True), d2)

    def _bulk(self, changes: list, now: datetime) -> tuple[list, str]:
        """Moves and retitles of copies already on Family flow, a few at a time or many. More than
        MAX_CHANGES_AT_ONCE in one read, past those his tap already let through, is held, like many
        cancels at once: it may be a bad read or a change of rules, and it would ring every family
        phone. One card asks, with the count and a few examples."""
        if len(changes) <= MAX_CHANGES_AT_ONCE:
            return changes, ""
        ok = set(self._bulk_state().get("approved") or [])
        rest = [c for c in changes if _change_sig(*c) not in ok]
        if len(rest) <= MAX_CHANGES_AT_ONCE:
            return changes, ""
        self._ask_bulk(rest, now)
        return [c for c in changes if _change_sig(*c) in ok], (
            f"Copies from Gmail: {len(rest)} changes to copies already on Family came at once, so they wait "
            "for your answer on the card.")

    def _ask_bulk(self, rest: list, now: datetime) -> None:
        d = self._bulk_state()
        sigs = sorted(_change_sig(*c) for c in rest)
        rev = hashlib.sha256("|".join(sigs).encode()).hexdigest()[:12]
        try:
            since = now - datetime.fromisoformat(d.get("asked_at", ""))
        except (TypeError, ValueError):
            since = None
        if since is not None and (since < BULK_ASK_AGAIN or (
                d.get("asked_rev") == rev and since < timedelta(seconds=BULK_TTL_S))):
            return                         # asked lately: one card, not one a read
        if self.chat_id is None:
            return
        local = ZoneInfo(self.tz)
        examples = []
        for row, _, want in sorted(rest, key=lambda c: _text(c[2].start))[:BULK_EXAMPLES]:
            was = f"{self._when_words(self._when(row['start']), local)}: {row['title']}"
            examples.append(f"{was}, becomes {self._when_words(want.start, local)}: {want.title}")
        text = "\n".join([
            f"{len(rest)} copies already on Family would change at once to follow your Gmail calendar "
            "(moved or retitled). That many at once can be a bad read, so they wait for you. For example:",
            *examples,
            "Make them changes them at the next read. Not now leaves them as they are, and I'll ask again tomorrow "
            "if they still wait."])
        with self.ledger.tx() as db:
            go = choices.mint(self.ledger, kind="family_copy_bulk_go", target=rev, chat_id=self.chat_id,
                              ttl_s=BULK_TTL_S, db=db)
            wait = choices.mint(self.ledger, kind="family_copy_bulk_wait", target=rev, chat_id=self.chat_id,
                                ttl_s=BULK_TTL_S, db=db)
            self.ledger.enqueue(chat_id=self.chat_id, kind="reply", text=render.fit(render.escape(text)), db=db,
                                buttons=[[("Make them", choices.callback_data(go)),
                                          ("Not now", choices.callback_data(wait))]],
                                binds=[{"type": "choice", "nonce": go}, {"type": "choice", "nonce": wait}])
            self._set_bulk({"approved": d.get("approved") or [], "asked_rev": rev, "asked_sigs": sigs,
                            "asked_at": iso(now)}, db)
            self.ledger.event("family_copy_bulk_asked", {"n": len(rest)}, db=db)

    def _on_bulk(self, kind: str, target: str) -> str:
        d = self._bulk_state()
        if not target or target != d.get("asked_rev"):
            return "These changes aren't the ones waiting now, so nothing changed."
        if kind == "family_copy_bulk_go":
            self._set_bulk({**d, "approved": list(d.get("asked_sigs") or []), "said": "go",
                            "said_at": iso(self.ledger.now())})
            self.calendar.read_soon(CONFIRM_AFTER)
            return "Making them. These copies on Family change at the next read; any others get their own card."
        self._set_bulk({**d, "said": "not_now", "said_at": iso(self.ledger.now())})
        return "Not now. Those copies stay as they are, and I'll ask again tomorrow if they still wait."

    # -- what's new ----------------------------------------------------------------------
    def _add_new(self, wants: dict, sources: dict, family: list, name: str) -> str:
        now = self.ledger.now()
        stopped = self._stopped_words()
        live = self._live()
        claimed = {caldav.href_path(r["href"]) for r in live if r["hand"]} | {r["uid"] for r in live}
        free = [i for i in family if caldav.href_path(i.href) not in claimed
                and i.occ.uid not in claimed and i.href not in self.deleted]
        ours = {i.occ.uid: i for i in free}
        listed_keys, listed_until = self._listed()
        listed_n, capped = 0, ""
        for key, want in sorted(wants.items(), key=lambda kv: _text(kv[1].start)):
            row = self.ledger.db.execute("SELECT state, start FROM family_copies WHERE key=?",
                                         (key,)).fetchone()
            again = row is not None and row["state"] == "done" and row["start"] != _text(want.start)
            if want.word in stopped or want.quiet or (
                    row is not None and not again and row["state"] not in ("cancelled", "lost")):
                continue
            # A finished copy is still on Family, so its event needs a new one.
            uid = _uid(f"{key}:{_text(want.start)}") if again else _uid(key)
            if uid in ours:
                # Written before, and the record of it lost (a crash between the write and the record):
                # this copy, not a second one. Round 2 of review: only a copy Harness itself wrote for
                # this very Gmail event (the uid made from its uid and recurrence id, and Harness's own
                # copy marker on it). An event someone else made on Family is never adopted, whatever
                # its uid: nothing is written over it either.
                if not caldav.is_own_copy(ours[uid].data, uid):
                    log.warning("family copy: an event that isn't Harness's holds a copy's id; left alone")
                    with self.ledger.tx() as db:
                        self.ledger.event("family_copy_not_adopted", {"key": key}, db=db)
                    continue
                self._adopt(key, want, ours[uid])
                free = [i for i in free if i.href != ours[uid].href]
                continue
            match = match_on_family(want, sources.get(key, ""), free, name)
            if match is not None:
                if _takeable(match.occ):
                    # Past the drive time, Gmail has already moved on: record where it really
                    # is, so the next read moves it.
                    off = _off_time(match, want)
                    held = replace(want, start=match.occ.start, end=match.occ.end) if off else want
                    self._insert(key, held, match.occ.uid, match.href, hand=1,
                                 seen=_seen_now(match))
                    free = [i for i in free if i.href != match.href]
                    if off and not _clearly_same(match, want):
                        row = self.ledger.db.execute("SELECT * FROM family_copies WHERE key=?",
                                                     (key,)).fetchone()
                        self._leave(row, "off")    # may be another thing that looks like it
                continue
            # Round 2 of review: one his Go ahead listed by name, in the window it showed, goes on up to
            # MAX_APPROVED_PER_READ a read; any other new one waits for the usual few a read and a day's limit.
            listed = key in listed_keys and self._moment(want.start) < listed_until
            if listed:
                if listed_n >= MAX_APPROVED_PER_READ:
                    continue
            elif not self._room(listed_n):
                capped = capped or self._capped()
                continue
            want = self._checked(key, want)
            out = self.client.put_copy(uid, want.title, want.start, want.end, now)
            if out.kind != "ok":
                return self._write_problem(out)
            self._insert(key, want, uid, "", hand=0)
            self._log("family_copy_added", key)
            self.writes += 1
            listed_n += listed
        return capped

    def _adopt(self, key: str, want: Want, item: caldav.Item) -> None:
        self._insert(key, want, item.occ.uid, "", hand=0)
        if not self._landed(item.occ, want):
            # Not as this read wants it: recorded as it is, and its basis unknown, so the next look moves
            # or retitles it.
            self._update({"key": key}, title=item.occ.summary, start=_text(item.occ.start),
                         end=_text(item.occ.end))
            with self.ledger.tx() as db:
                self.ledger.set_meta(BASIS + key, "adopted", db)
        self._log("family_copy_adopted", key)

    def _checked(self, key: str, want: Want) -> Want:
        """The last look before a write: if its Gmail event is private now, only "Name busy" goes."""
        if want.private or self._private_now(key):
            busy = fixed_title(want.word, self.name(), True)
            return replace(want, title=busy, fixed=busy, real="", ask="", private=True)
        return want

    def _private_now(self, key: str) -> bool:
        feeds = self._gmail_feeds()
        if len(feeds) != 1 or feeds[0].ahead is None:
            return False                   # nothing newer to go by than the read the want came from
        return any(o.private for o in feeds[0].ahead.occurrences if _key(o) == key)

    def _write_problem(self, out: caldav.Outcome) -> str:
        log.warning("family copy: a write answered %s (%s)", out.kind, out.status)
        return ("Copies from Gmail: the last change to Family didn't go through ("
                f"{out.kind}). I'll try again at the next read.")

    # -- the list card, before any new copy is written (0.25.0) -------------------------------
    def _plan(self) -> dict:
        try:
            d = json.loads(self.ledger.get_meta(PLAN) or "{}")
        except ValueError:
            d = {}
        return d if isinstance(d, dict) else {}

    def _set_plan(self, d: dict, db=None) -> None:
        if db is not None:
            self.ledger.set_meta(PLAN, json.dumps(d, sort_keys=True), db)
            return
        with self.ledger.tx() as d2:
            self.ledger.set_meta(PLAN, json.dumps(d, sort_keys=True), d2)

    def _approved(self, words: copy_words.Words, wants: dict, now: datetime) -> tuple[bool, str]:
        """His Go ahead for these word lists, and what to tell while there isn't one. The first run, and
        any change of the lists, gets one card listing the new copies over the next 14 days; no new copy
        is written until he taps Go ahead on that very list. Not now waits a week, or for the next change
        of the lists. Copies already on Family are followed all the while."""
        d = self._plan()
        if d.get("approved") == words.digest:
            return True, ""
        asked = d.get("asked") == words.digest and not d.get("stale")
        if asked and d.get("said") == "not_now":
            try:
                again = now - datetime.fromisoformat(d.get("said_at", "")) >= NOT_NOW_FOR
            except (TypeError, ValueError):
                again = True
            if not again:
                return False, ""
        elif asked:
            try:
                live = now - datetime.fromisoformat(d.get("asked_at", "")) < timedelta(seconds=MAX_TTL_S)
            except (TypeError, ValueError):
                live = False
            if live:                       # the card is still there to tap; one past its time is asked again
                return False, WAITING
        if self.chat_id is None:
            return False, WAITING
        self._preview(words, wants, now, first=not d.get("approved"))
        return False, WAITING

    def _preview_items(self, wants: dict, now: datetime) -> list[tuple]:
        """The new copies the card lists: (start, when in words, the title that would be written, its copy key:
        the Gmail event's uid and recurrence id)."""
        local = ZoneInfo(self.tz)
        horizon = now + timedelta(days=PREVIEW_DAYS)
        rows = {r["key"]: r for r in self.ledger.db.execute("SELECT key, state FROM family_copies").fetchall()}
        stopped = self._stopped_words()
        on = []
        for key, w in wants.items():
            begins = self._moment(w.start)
            row = rows.get(key)
            if w.quiet or not (now < begins < horizon) or w.word in stopped:
                continue
            if row is None or row["state"] in ("cancelled", "lost"):
                on.append((begins, self._when_words(w.start, local), w.title, key))
        return sorted(on)

    @staticmethod
    def _revision(items: list[tuple]) -> str:
        """The list exactly as the card shows it, and the very events behind each line."""
        return hashlib.sha256(json.dumps([[when, title, key] for _, when, title, key in items]
                                         ).encode()).hexdigest()[:12]

    def _preview(self, words: copy_words.Words, wants: dict, now: datetime, *, first: bool) -> None:
        on = self._preview_items(wants, now)
        rev = self._revision(on)
        head = ("Copies from your Gmail calendar to Family now pick by new rules." if first else
                "The word lists for copies from your Gmail calendar to Family changed.")
        parts = [head, f"Over the next {PREVIEW_DAYS} days these new copies would go on Family:"]
        parts += _lines(on) or ["(nothing)"]
        parts.append("Copies already on Family keep their words until their Gmail event changes, and they keep "
                     "following moves and cancellations while this waits. No new copy is written until you tap "
                     f"Go ahead. Then these go on, up to {MAX_APPROVED_PER_READ} a read, and any others a few at a "
                     "time.")
        text = "\n".join(parts)
        stamp = iso(now)
        target = f"{words.digest}:{rev}"
        with self.ledger.tx() as db:
            go = choices.mint(self.ledger, kind="family_copy_go", target=target, chat_id=self.chat_id,
                              ttl_s=MAX_TTL_S, db=db)
            later = choices.mint(self.ledger, kind="family_copy_not_now", target=target,
                                 chat_id=self.chat_id, ttl_s=MAX_TTL_S, db=db)
            self.ledger.enqueue(chat_id=self.chat_id, kind="reply", text=render.fit(render.escape(text)), db=db,
                                buttons=[[("Go ahead", choices.callback_data(go)),
                                          ("Not now", choices.callback_data(later))]],
                                binds=[{"type": "choice", "nonce": go}, {"type": "choice", "nonce": later}])
            d = self._plan()
            # Round 2 of review: Go ahead is for exactly these events (uid and recurrence id) in this window.
            self._set_plan({"approved": d.get("approved", ""), "asked": words.digest, "asked_rev": rev,
                            "asked_at": stamp, "asked_keys": sorted(k for *_, k in on),
                            "asked_until": iso(now + timedelta(days=PREVIEW_DAYS))}, db)
            self.ledger.event("family_copy_plan_asked", {"on": len(on)}, db=db)

    def _when_words(self, value, local: ZoneInfo) -> str:
        if isinstance(value, datetime):
            t = value.astimezone(local)
            hour = t.hour % 12 or 12
            return f"{t:%a %b} {t.day}, {hour}:{t:%M} {'PM' if t.hour >= 12 else 'AM'}"
        return f"{value:%a %b} {value.day}"

    def _wants_now(self, now: datetime) -> dict | None:
        """What the last read wants, worked out again for a tap; None when it can't be."""
        feeds = self._gmail_feeds()
        words = copy_words.load(self.ledger)
        if len(feeds) != 1 or feeds[0].ahead is None or words is None or not self.name():
            return None
        planned = plan(feeds[0].ahead.occurrences, self.name(), self.tz, words, self._home(), self._shown())
        return {k: w for k, w in planned.items() if self._ends(w) > now}

    # -- a copy's words change only with its event ----------------------------------------
    def _changed(self, key: str) -> bool:
        """Its Gmail event's title, time, place or class differs from when the copy was last written."""
        old = self.ledger.get_meta(BASIS + key)
        new = self.bases.get(key)
        return old is not None and new is not None and old != new

    def _seed_bases(self) -> None:
        """A copy from before bases were kept has its event as it is now taken as written: a basis is
        recorded, and nothing is written to Family."""
        have = {r["key"][len(BASIS):] for r in self.ledger.db.execute(
            "SELECT key FROM meta WHERE substr(key, 1, ?)=?", (len(BASIS), BASIS)).fetchall()}
        missing = [r["key"] for r in self._live() if r["key"] not in have and r["key"] in self.bases]
        if missing:
            with self.ledger.tx() as db:
                for key in missing:
                    self.ledger.set_meta(BASIS + key, self.bases[key], db)

    def _set_basis(self, key: str, want: Want) -> None:
        if want.basis:
            with self.ledger.tx() as db:
                self.ledger.set_meta(BASIS + key, want.basis, db)

    def _forget_bases(self) -> None:
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE substr(key, 1, ?)=? AND substr(key, ?) NOT IN"
                       " (SELECT key FROM family_copies WHERE state='live')",
                       (len(BASIS), BASIS, len(BASIS) + 1))

    # -- his real title, by his tap ---------------------------------------------------------
    def _answers(self) -> dict[str, dict]:
        out = {}
        for r in self.ledger.db.execute("SELECT key, value FROM meta WHERE substr(key, 1, ?)=?",
                                        (len(REAL), REAL)).fetchall():
            try:
                d = json.loads(r["value"])
            except ValueError:
                continue
            if isinstance(d, dict):
                out[r["key"][len(REAL):]] = d
        return out

    def _shown(self) -> frozenset:
        """The ask_keys he said Show it for."""
        return frozenset(k for k, d in self._answers().items() if d.get("state") == "yes")

    def _ask_real(self, wants: dict, now: datetime) -> None:
        """One card per series and exact text whose fixed-words copy is on Family: show his own title and
        place there instead? Private events never get one. Only ever to his private chat."""
        if self.chat_id is None:
            return
        answers = self._answers()
        stamp = iso(now)
        open_n = sum(1 for d in answers.values() if d.get("state") == "asked" and d.get("starts", "") > stamp)
        live = {r["key"]: r for r in self._live() if not r["hand"]}
        sent = 0
        today = self._today("family_copy_real_asked")
        for key, w in sorted(wants.items(), key=lambda kv: _text(kv[1].start)):
            if sent >= MAX_ASKS_PER_READ or open_n >= MAX_OPEN_ASKS or today + sent >= MAX_ASKS_PER_DAY:
                return
            begins = self._moment(w.start)
            if w.private or not w.real or not w.ask or w.title == w.real or key not in live \
                    or w.ask in answers or not (now < begins < now + ASK_AHEAD):
                continue
            self._send_ask(w, begins, now)
            answers[w.ask] = {"state": "asked"}
            sent += 1
            open_n += 1

    def _send_ask(self, w: Want, begins: datetime, now: datetime) -> None:
        when = self._when_words(w.start, ZoneInfo(self.tz))
        text = (f"Your <b>{render.escape(w.source)}</b> ({when}) is on Family as "
                f"<b>{render.escape(w.fixed)}</b>. Show it there as <b>{render.escape(w.real)}</b> instead?"
                + (" Your answer covers every one in the series with this same title and place."
                   if w.repeats else ""))
        ttl = int(min(MAX_TTL_S, max(MIN_TTL_S, (begins - now).total_seconds())))
        with self.ledger.tx() as db:
            show = choices.mint(self.ledger, kind="family_copy_show", target=w.ask, chat_id=self.chat_id,
                                ttl_s=ttl, db=db)
            keep = choices.mint(self.ledger, kind="family_copy_keep", target=w.ask, chat_id=self.chat_id,
                                ttl_s=ttl, db=db)
            self.ledger.enqueue(chat_id=self.chat_id, kind="reply", text=render.fit(text), db=db,
                                buttons=[[("Show it", choices.callback_data(show)),
                                          ("Keep fixed words", choices.callback_data(keep))]],
                                binds=[{"type": "choice", "nonce": show}, {"type": "choice", "nonce": keep}])
            self.ledger.set_meta(REAL + w.ask, json.dumps(
                {"state": "asked", "at": iso(now), "starts": iso(begins), "fixed": w.fixed, "series": w.series,
                 "real": w.real}), db)
            self.ledger.event("family_copy_real_asked", {}, db=db)

    def on_choice(self, kind: str, target: str) -> str:
        """His taps on this module's cards. Each changes only records here: Family changes at the next
        read, by the same plain code and limits as every copy."""
        now = self.ledger.now()
        if kind in ("family_copy_go", "family_copy_not_now"):
            words = copy_words.load(self.ledger)
            d = self._plan()
            digest, _, rev = (target or "").partition(":")
            if words is None or digest != words.digest:
                return "The word lists changed since this card, so nothing changed. A new card comes at the next read."
            if d.get("approved") == words.digest:
                return "Already going ahead. Nothing changed."
            if kind == "family_copy_go":
                wants = self._wants_now(now)
                current = self._revision(self._preview_items(wants, now)) if wants is not None else None
                if rev != d.get("asked_rev") or rev != current:
                    # Go ahead is for the very list he read: a list that has changed since is asked anew.
                    self._set_plan({**d, "stale": True})
                    self.calendar.read_soon(CONFIRM_AFTER)
                    return ("What would go on Family changed since this card, so nothing changed. A card with "
                            "the new list comes at the next read.")
                self._set_plan({"approved": words.digest, "asked": words.digest, "asked_rev": rev, "said": "go",
                                "said_at": iso(now), "keys": list(d.get("asked_keys") or []),
                                "until": d.get("asked_until", "")})
                self.calendar.read_soon(CONFIRM_AFTER)
                return ("Going ahead. New copies from your Gmail calendar go on Family from the next read, a "
                        "few at a time.")
            self._set_plan({**d, "said": "not_now", "said_at": iso(now)})
            return ("Not now. No new copies go on Family; ones already there keep following your Gmail "
                    "calendar. I'll ask again in a week, or when the word lists change.")
        if kind in ("family_copy_bulk_go", "family_copy_bulk_wait"):
            return self._on_bulk(kind, target)
        if kind in ("family_copy_show", "family_copy_keep"):
            raw = self.ledger.get_meta(REAL + (target or ""))
            try:
                d = json.loads(raw) if raw else None
            except ValueError:
                d = None
            if not isinstance(d, dict):
                return "Nothing changed."
            if d.get("state") != "asked":
                return "Already settled. Nothing changed."
            yes = kind == "family_copy_show"
            if yes and self._private_series(d.get("series", ""), now):
                with self.ledger.tx() as db:
                    self.ledger.set_meta(REAL + target, json.dumps({**d, "state": "private",
                                                                    "said_at": iso(now)}), db)
                    self.ledger.event("family_copy_real_private", {}, db=db)
                return "It's marked private on Gmail now, so Family keeps only busy. Nothing changed."
            with self.ledger.tx() as db:
                self.ledger.set_meta(REAL + target, json.dumps({**d, "state": "yes" if yes else "no",
                                                                "said_at": iso(now)}), db)
                self.ledger.event("family_copy_real_" + ("shown" if yes else "kept"), {}, db=db)
            if yes:
                self.calendar.read_soon(CONFIRM_AFTER)
                return (f"Got it. Family will show {render.escape(d.get('real') or 'your own title')} from the "
                        "next read, where your event still reads exactly that.")
            return f"Kept. Family keeps {render.escape(d.get('fixed') or 'the fixed words')}."
        return "Nothing changed."

    def _private_series(self, series: str, now: datetime) -> bool:
        """At his tap: is any event of this series private now, or can't that be told?"""
        wants = self._wants_now(now)
        if wants is None:
            return True
        feeds = self._gmail_feeds()
        return any(o.private for o in feeds[0].ahead.occurrences if series_of(o) == series)

    # -- the record ----------------------------------------------------------------------
    def _insert(self, key: str, want: Want, uid: str, href: str, *, hand: int,
                seen: str = "") -> None:
        now = iso(self.ledger.now())
        with self.ledger.tx() as db:
            db.execute(
                "INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end,"
                " state, missing, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,'live',0,?,?)"
                " ON CONFLICT(key) DO UPDATE SET uid=excluded.uid, href=excluded.href,"
                " hand=excluded.hand, seen=excluded.seen, title=excluded.title,"
                " start=excluded.start, end=excluded.end, state='live', missing=0,"
                " updated_at=excluded.updated_at",
                (key, uid, href, hand, seen, want.word, want.title, _text(want.start),
                 _text(want.end),
                 now, now))
            if want.basis:
                self.ledger.set_meta(BASIS + key, want.basis, db)

    def _set(self, row, state: str) -> None:
        self._update(row, state=state)

    def _leave(self, row, why: str) -> None:
        """No longer followed. Never silently: a copy left behind is a wrong calendar."""
        self._set(row, "hands_off")
        self._note(row, why)

    def _note(self, row, why: str) -> None:
        log.warning("family copy: %s copy of %s not followed (%s)", row["word"], row["start"][:10], why)
        with self.ledger.tx() as db:
            self.ledger.event("family_copy_left_alone", {
                "key": row["key"], "word": row["word"], "start": row["start"], "why": why}, db=db)

    def _left_alone(self, since: str) -> str:
        """Which ones, each by name and why, in fixed words: a fact, nothing for him to go and do."""
        said = []
        named = set()
        more = 0
        for r in self.ledger.db.execute("SELECT detail FROM events WHERE kind='family_copy_left_alone'"
                                        " AND at>=?", (since,)):
            try:
                d = json.loads(r["detail"])
                day = _first_day(self._when(d["start"]), ZoneInfo(self.tz))
                text = f"{d['word']} {day:%b} {day.day} ({_WHY[d['why']]})"
                if d["key"] in named:
                    continue               # given up on again after a retry: once is enough
                named.add(d["key"])
            except (ValueError, KeyError, TypeError, AttributeError):
                more += 1                  # an odd record mustn't cost the morning's digest
                continue
            said.append(text)              # every one by name, never "and N more"
        if more:
            said.append(f"{more} whose record couldn't be read")
        return "Left alone, no longer kept in step: " + ", ".join(said) + "." if said else ""

    def _revive(self, family: caldav.Read, now: datetime, until: datetime) -> None:
        """Once, on the update that stopped leaving copies behind by mistake: any it gave up
        on that's still exactly as it left it goes back to being followed. Needs a whole read,
        since it only gets the one try. One whose day has passed is finished, so if its event
        moved on, that gets a new copy. One the list leaves out gets a few reads to turn up, and
        any it can't follow after that is named once, so none stays stale unsaid."""
        if self.ledger.get_meta(REVIVED) or not family.items or family.unreadable:
            return
        unseen = False
        items = {caldav.href_path(i.href): i for i in family.items}
        by_uid = {i.occ.uid: i for i in family.items}
        live = self._live()
        held = {caldav.href_path(r["href"]) for r in live if r["hand"]} | {r["uid"] for r in live}
        for row in self.ledger.db.execute(
                "SELECT * FROM family_copies WHERE state='hands_off'").fetchall():
            start, end = self._when(row["start"]), self._when(row["end"])
            if self._moment(end) <= now:
                self._set(row, "done")
                continue
            path = caldav.href_path(row["href"])
            item = items.get(path) if row["hand"] else by_uid.get(row["uid"])
            if item is None:
                unseen = unseen or self._moment(start) < until
                continue
            claim = path if row["hand"] else row["uid"]
            if claim in held:
                continue
            if _still_seen(row, item) if row["hand"] else (
                    self._as_written(item.occ, row, start, end) and not caldav.details(item.data)):
                self._update(row, state="live", missing=0)
                held.add(claim)
                log.info("family copy: following a %s copy again", row["word"])
        tries = int(self.ledger.get_meta(REVIVE_TRIES) or 0) + 1
        with self.ledger.tx() as db:
            self.ledger.set_meta(REVIVE_TRIES, str(tries), db)
        if unseen and tries < HOLD_READS:
            return
        for row in self.ledger.db.execute(
                "SELECT * FROM family_copies WHERE state='hands_off'").fetchall():
            self._note(row, "earlier")
        with self.ledger.tx() as db:
            self.ledger.set_meta(REVIVED, "1", db)

    def _tell_once(self, family: caldav.Read) -> None:
        """Once per start: where his own copies stand. Words and dates only."""
        if getattr(self, "_told", False):
            return
        self._told = True
        for r in self.ledger.db.execute("SELECT word, state, start, missing FROM family_copies"
                                        " WHERE hand=1 OR state='hands_off'").fetchall():
            log.info("family copy: %s %s %s missing=%s", r["word"], r["start"][:10], r["state"], r["missing"])
        log.info("family copy: read %d events, %d unreadable", len(family.items), family.unreadable)

    def _update(self, row, **fields) -> None:
        cols = ", ".join(f"{name}=?" for name in fields)
        with self.ledger.tx() as db:
            db.execute(f"UPDATE family_copies SET {cols}, updated_at=? WHERE key=?",
                       (*fields.values(), iso(self.ledger.now()), row["key"]))

    def _log(self, kind: str, key: str) -> None:
        with self.ledger.tx() as db:
            self.ledger.event(kind, {"key": key}, db=db)


def _lines(items: list) -> list[str]:
    """Every one by name: 14 days of his copies is a short list."""
    return [f"{when}: {title}" for _, when, title, *_ in sorted(items)]


def _change_sig(row, item, want: Want) -> str:
    """One change to a copy already on Family: that copy, to exactly this title and these times."""
    return hashlib.sha256(f"{row['key']}|{want.title}|{_text(want.start)}|{_text(want.end)}".encode()
                          ).hexdigest()[:16]


def _takeable(occ: ical.Occurrence) -> bool:
    """A plain one-off of his. Anything with people or a repeat stays his alone, and an
    add he asked for already has its own Undo."""
    return not (occ.attendees or occ.organizer or occ.instance or occ.uid.startswith("hx-"))


def _seen(occ: ical.Occurrence) -> str:
    """His event as it was taken over. If it changes, it isn't ours to touch."""
    return f"{occ.summary}|{occ.start.isoformat()}|{occ.end.isoformat()}"


def _seen_now(item: caldav.Item) -> str:
    """With a note or place, which the reader's title and times don't show."""
    extra = hashlib.sha256("\n".join(caldav.details(item.data)).encode()).hexdigest()[:16]
    return f"{_seen(item.occ)}|{extra}"


def _off_time(item: caldav.Item, want: Want) -> bool:
    return isinstance(want.start, datetime) and isinstance(item.occ.start, datetime) \
        and abs(item.occ.start - want.start) > SLOP


def _clearly_same(item: caldav.Item, want: Want) -> bool:
    """Close in time and a word in common isn't enough to rewrite someone's event: the very
    title a copy has, the same length, and no note. A place is his PT's usual."""
    return (item.occ.summary.strip() == want.title
            and item.occ.end - item.occ.start == want.end - want.start
            and not any(x.upper().startswith("DESCRIPTION") for x in caldav.details(item.data)))


def _still_seen(row, item: caldav.Item) -> bool:
    """A row from before that was added holds only the title and times."""
    return row["seen"] in (_seen_now(item), _seen(item.occ))


def _text(value) -> str:
    return value.isoformat()

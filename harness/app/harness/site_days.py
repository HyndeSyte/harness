"""His days ahead, for the calendar on his site (0.29.6): at the start, after a plan that changed something, and every 15
minutes, one signed message to Cain's link, which seals it for his devices and keeps it in memory only. The shape is
surface/shared/calendar.ts (DaysAhead); tests/fixtures/days-ahead.json is an example of it.

Real titles go to the link and nowhere else: nothing here is written down, and a log line holds a count or a kind of
error only. Never notes, who is on an event, links or mail addresses; of a guest list only who sent an invitation, by
name (invites.py). A dial-in number or a meeting id he wrote in a title or a place stays: the days travel sealed to his
own devices, and he needs them there. They are in no log.

What the App made itself is left out by the ledger's ids and the App's own mark, never by a title. An add he asked for
(family_adds) carries the mark too, and is listed. An event that can't be placed never leaves its day looking free: it
shows as UNSHOWN on its day, or, with no day to be read, its calendar has no time of reading until it reads again.
Each event he has on Gmail carries the minutes before it at which his own calendar alerts him (reminders.py), for the
reminders on his phone; a Family event, those of its block there. Never a guess: not known, it carries none. His usual
minutes go beside the days, and the link goes by those until an event's own are known. A link from before drops them.
Nothing here can hold up or break the sync: it runs after the sync's own turn, any error is caught, and the sending has
a thread of its own.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Callable
from zoneinfo import ZoneInfo

from . import google_cal, reminders, scrub, sync_engine, sync_write, work_busy
from .cain_relay import LinkError
from .sync_model import CALENDARS, DRIVE_BACK, DRIVE_THERE, FAMILY, KIDS, PERSONAL, SCHOOL_DROP, SCHOOL_PICK, Issue
from .sync_store import ACTIVE, SHADOW

log = logging.getLogger("harness.site_days")

DAYS = 42                                # today and the 41 days after it
EVERY = timedelta(minutes=15)
AGAIN = timedelta(minutes=1)             # after one that failed or was refused, for good
LASTING = timedelta(minutes=30)          # failing this long: one health item, cleared by the next that goes
HEALTH = "site|days"
WORK_HEALTH = "site|work"                # work's busy times failing or refused for long (work_busy.LASTS)
WORK_SAID = {"failed": "Work's busy times haven't been read for over two hours, so his site shows none.",
             "refused": "Google has shown the App nothing of the work calendar for over a day: it isn't shared with the App."}
NO_MINUTES = "site|reminders"            # the script in his Google account answered once and doesn't any more
NO_MINUTES_SAID = "Your reminder times can't be read from Google, so Cain sends no reminders until they can."
LOST_MINUTES = "site|reminders-lost"     # a fault of the App's own in working them out
LOST_MINUTES_SAID = "The App couldn't work out the reminder times of some events, so Cain sends no reminders for those."
MINUTES_LAST = "site_days:minutes"       # when it last answered; empty once it was stopped on purpose
BYTES_MAX = 64 * 1024                    # calendar.ts: DAYS_BYTES_MAX, EVENTS_MAX, EVENT_TITLE_MAX, PLACE_MAX
EVENTS_MAX, TITLE_MAX, PLACE_MAX = 800, 200, 300
UNSHOWN = "Something here couldn't be shown"
NAMES = {PERSONAL: "me", FAMILY: "family"}
BLOCKS = {KIDS: ("me", "You have the kids"),      # his own blocked hours; "maybe" (the App can't tell) is not listed
          DRIVE_THERE: ("drive", "Drive there"), DRIVE_BACK: ("drive", "Drive back"),
          SCHOOL_DROP: ("school", "School drop-off"), SCHOOL_PICK: ("school", "School pickup")}
# What a line can't hold: controls and line ends, a byte order mark (blank to the page), half a character.
_BREAKS = re.compile("[\x00-\x1f\x7f\u2028\u2029\ufeff\ud800-\udfff]+")
_LINKS = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+|\bmailto:\S+|\bwww\.\S+|(?-i:\b[A-Za-z0-9.-]+\.(?:[a-z]{2,6}|[A-Z]{2,6})/\S*)"
                    r"|[\w.+-]+@[\w.-]+\.[a-z]{2,}\b", re.I)


def _line(text: str, most: int) -> str:
    """One line of at most `most` characters, without a link or a mail address."""
    clean = _BREAKS.sub(" ", (text or "")[:2000])
    bare = _LINKS.sub(" ", clean)
    if bare != clean:
        bare = bare.strip(" ,;:|<>([-")
    return " ".join(bare.split())[:most].strip()


def _name(key: str) -> str:
    return hashlib.sha256(f"site-days\n{key}".encode()).hexdigest()[:24]


def _moment(t: datetime) -> str:
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _span(start, end) -> tuple[str, str]:
    if isinstance(start, datetime):
        s = _moment(start)
        return s, max(s, _moment(end))
    return start.isoformat(), max(start + timedelta(days=1), end).isoformat()


def _others(src, me=frozenset()) -> bool:
    """Whether anyone but him is on it (a room is no one). `me`: his own addresses, lower-cased; Family's name isn't one."""
    people = [*src.attendees, src.organizer] if src.attendees else []
    return any(p and p != src.calendar_name.lower() and p not in me and not p.endswith("@resource.calendar.google.com")
               for p in people)


def _guests(src) -> set:
    """The addresses on an event, lower-cased. The sync stores each as text; one still in Google's form is read too."""
    return {str(p.get("email", "") if isinstance(p, dict) else p).strip().lower() for p in src.attendees}


def _day_of(cal: str, raw: str, zone: ZoneInfo) -> date | None:
    """The one day of a single event the sync couldn't read whole. None when it repeats, runs past that day, names a
    time zone that isn't one, or says no day: then nothing can say which days it covers."""
    try:
        if cal == PERSONAL:
            e = json.loads(raw)
            if e.get("recurrence"):
                return None
            said = [(e[f].get("dateTime") or e[f]["date"], e[f].get("timeZone")) for f in ("start", "end")]
        else:
            # The event's own lines only: a time zone's rules and an alarm's length are in the same text.
            blocks = re.findall(r"^BEGIN:VEVENT\r?\n(.*?)^END:VEVENT", re.sub(r"\r?\n[ \t]", "", raw), re.M | re.S)
            own = re.sub(r"^BEGIN:(\w+)\r?\n.*?^END:\1\r?\n", "", blocks[0], flags=re.M | re.S) if len(blocks) == 1 else ""
            if not own or re.search(r"^(?:RRULE|RDATE|DURATION)\b", own, re.M):
                return None
            lines = {}
            for n, params, t in re.findall(r'^(DTSTART|DTEND)((?:;[^=;:]+=(?:"[^"]*"|[^;:\r\n]*))*):([0-9TZ]+)\r?$', own, re.M):
                zone_said = re.search(r';TZID=(?:"([^"]*)"|([^;:]*))', params)
                lines[n] = (t, (zone_said.group(1) or zone_said.group(2)) if zone_said else None)
            said = [lines["DTSTART"], lines.get("DTEND", lines["DTSTART"])]
        days = []
        for text, tzid in said:
            when = datetime.fromisoformat(text.replace("Z", "+00:00"))
            if when.tzinfo is None and tzid and len(text) > 10:
                when = when.replace(tzinfo=ZoneInfo(tzid))
            days.append((when.astimezone(zone) if when.tzinfo else when))
        whole = len(said[1][0]) <= 10                    # an all-day event ends on the day after its last
        last = days[1] - (timedelta(days=1) if whole else timedelta(microseconds=1))
        return days[0].date() if last.date() <= days[0].date() <= days[1].date() else None
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        return None


def build(sources: dict, wants: dict, read: Callable, *, tz: str, now: datetime, mine: Callable, test: Callable,
          lost=(), days: int = DAYS, me=frozenset(), on: Callable = lambda key: True,
          work=(None, []), guest: str = "", held: dict | None = None,
          invite: Callable = lambda src: None,
          alerts: tuple[dict, datetime | None, int | None] = ({}, None, None)) -> tuple[dict, int]:
    """The message, and how many events it couldn't show. `mine(src)`: a block the App made. `test(key)`: the sync's own
    test. `lost`: (calendar, id, day or None) of each event the sync couldn't read. `read(cals)`: when each calendar was
    last read whole, given those with an event that has no one day. `me`: his own addresses. `on(key)`: whether that
    block is really on his calendar; one only planned is not listed. `work`: (when work's busy times were read, the
    stretches). `guest`: the work calendar's address; an event with it as a guest is on work already, never copied.
    `invite(src)`: what the page is told of an invitation (invites.py).
    `alerts`: by key, the minutes before it he is alerted (None: he isn't), for each one that is known; when his
    reminders were last read; and his usual minutes, for an event that isn't among them."""
    zone = ZoneInfo(tz)
    first = now.astimezone(zone).date()
    rows: list[tuple[date, date, dict]] = []             # its first and last day at home, and the event
    bad, seen, nowhere = 0, set(), set()
    minutes, minutes_at, usual = alerts

    def put(key: str, start, end, title: str, name: str, cal: str, **more) -> None:
        nonlocal bad
        try:
            s, e = _span(start, end)
            if isinstance(start, datetime):
                a = start.astimezone(zone).date()
                b = max(a, (end - timedelta(microseconds=1)).astimezone(zone).date())
            else:
                a, b = start, date.fromisoformat(e) - timedelta(days=1)
        except (TypeError, ValueError, OverflowError, AttributeError):
            unshown(key, start.astimezone(zone).date() if isinstance(start, datetime) else start, cal)
            return
        k = _name(key)
        if name != "drive" and isinstance(start, datetime) and key in minutes:
            more["a"] = minutes[key]
        if b >= first and k not in seen:
            rows.append((a, b, {"k": k, "t": title, "s": s, "e": e, "c": name, **more}))
            seen.add(k)

    def unshown(key: str, day, cal: str) -> None:
        nonlocal bad
        if not isinstance(day, date):
            nowhere.add(cal)                 # no one day: it may be going on today
        elif day >= first:
            put(key, day, day, UNSHOWN, NAMES[cal], cal)
        else:
            return                           # its one day is gone by
        bad += 1

    for cal, rid, day in lost:
        unshown(f"lost|{cal}|{rid}", day, cal)
    # What the script that fills his work calendar copies there: the timed events on his own calendar, the App's blocks
    # among them, but none cancelled, declined, marked free or with work as a guest; and no block only planned.
    # A block's hours are the ones really on his calendar (`held`: its stored row), not the plan's newer wish: those
    # are what he sees there and what is copied to work.
    def hours(key: str, x) -> tuple:
        row = (held or {}).get(key)
        return (row.start, row.end) if row is not None else (x.start, x.end)

    copied = {}
    for a, b in [*((s.start, s.end) for s in sources.values() if s.cal == PERSONAL and not s.cancelled and not s.transparent
                   and s.partstat.upper() != "DECLINED" and not (guest and guest.strip().lower() in _guests(s))),
                 *(hours(key, x) for key, x in wants.items() if x.cal == PERSONAL and on(key))]:
        if isinstance(a, datetime) and isinstance(b, datetime):
            copied[work_busy.hours(a, b)] = (a, b)
    for key, src in sources.items():
        if src.cancelled or test(key) or mine(src):
            continue
        asked = invite(src)
        if src.partstat.upper() == "DECLINED" and (asked or {}).get("st", "wait") == "wait":
            continue                             # one he just said No to on his site stays until he has seen it went
        place = _line(src.location, PLACE_MAX)
        put(key, src.start, src.end, _line(src.title, TITLE_MAX) or "(no title)", NAMES[src.cal], src.cal,
            **({"p": place} if place else {}), **({"r": True} if src.inst else {}), **({"g": True} if _others(src, me) else {}),
            **({"i": asked} if asked else {}))
    for key, want in wants.items():
        if want.role in BLOCKS and not test(want.source) and on(key):
            name, title = BLOCKS[want.role]
            put(key, *hours(key, want), title, name, want.cal, o=_name(want.source))

    rows.sort(key=lambda r: (r[2]["s"] + "\n" + r[2]["k"]))
    whole = {NAMES[c]: _moment(t) if t else None for c, t in read(nowhere).items()}

    def made(last: date, events: list) -> dict:
        """The message with these events. Work's stretches go by them: one is his own copy, and left out, only when
        its hours are those of events the script copies to work and this message shows. `work_same` counts those, as
        a meeting of work's own with exactly such hours can't be told from the copy."""
        keys = {e["k"] for e in events}
        shown = {work_busy.hours(e["s"], e["e"]) for e in events if len(e["s"]) > 10}
        try:
            at, near = work[0], work_busy.in_days(work[1] if work[0] else [], first, last, zone)
            if at:
                work_busy.unreadable()           # read whole: a stretch that can't be read later is said again
        except (TypeError, ValueError, IndexError, KeyError, OverflowError) as e:
            at, near = None, []              # a stretch that can't be read: work's times weren't read whole
            work_busy.unreadable(type(e).__name__)
        left = work_busy.not_his(near, [copied[h] for h in shown if h in copied])
        return {"v": 1, "made": _moment(now), "tz": tz, "from": first.isoformat(), "to": last.isoformat(),
                "read": {**whole, "work": at, "alerts": _moment(minutes_at) if minutes_at else None,
                         **({"work_same": len(near) - len(left)} if len(near) > len(left) else {})},
                "events": [{f: v for f, v in e.items() if f != "o" or v in keys} for e in events],
                "work": left, **({"usual": usual} if minutes_at else {})}

    while True:
        last = first + timedelta(days=days - 1)
        events = [e for a, _, e in rows if a <= last]
        body = made(last, events)
        # As it is sent, every character beyond ASCII written out: never less than the size the link counts.
        if len(events) <= EVENTS_MAX and len(json.dumps(body)) <= BYTES_MAX:
            return body, bad
        if days > 1:
            days -= 1
            continue
        # One day holds more than fits: its latest go, and one line on that day says something isn't shown.
        cut = {"k": _name(f"cut|{first}"), "t": UNSHOWN, "s": first.isoformat(), "e": (first + timedelta(days=1)).isoformat(),
               "c": NAMES[PERSONAL]}
        fits, over = 0, min(len(events), EVENTS_MAX)     # `fits` of them go, `over` don't
        while True:
            keep = (fits + over) // 2
            body = made(last, sorted([cut, *events[:keep]], key=lambda e: e["s"] + "\n" + e["k"]))
            fits, over = (keep, over) if len(json.dumps(body)) <= BYTES_MAX else (fits, keep)
            if over - fits <= 1 and keep == fits:
                return body, bad + len(events) - keep


def planned_only(wants: dict, live: set) -> int:
    """How many of the blocks the page lists are planned and not on his calendar: those aren't listed."""
    return sum(1 for key, want in wants.items() if want.role in BLOCKS and key not in live)


def _within(now: datetime, then: datetime | None, span: timedelta) -> bool:
    """Less than `span` since `then`. Not when the clock was set back past it: that never holds a send."""
    return then is not None and timedelta(0) <= now - then < span


def _thread(job: Callable[[], None]) -> None:
    threading.Thread(target=job, name="site-days", daemon=True).start()


class SiteDays:
    """What the sync calls at the end of each turn. `send`: CainLink.calendar."""

    def __init__(self, sync, send: Callable[[dict], None], *, spawn: Callable = _thread, invites=None):
        self.sync, self.send, self.spawn, self.invites = sync, send, spawn, invites
        self._stamp = ""                         # how his answers to invitations stood when it last went
        self._shut = self._missed = False        # an error with invitations: logged once until a turn without one; this turn
        self._going = False
        self._plan, self._day = None, None       # the plan and the day last put together
        self._sent = ""                          # what went last, without its times of reading
        self._sent_at: datetime | None = None
        self._failed_at: datetime | None = None
        self._said = False                       # a failure is logged once
        self._bad = 0                            # the count of events not shown, logged when it changes
        self._since: datetime | None = None      # the first of the failures still going on
        self._ill: bool | None = None            # whether its health item is open; None until looked at once
        self.me: Callable[[], set] = lambda: set()       # his own addresses, set by the caller
        self._mute: dict[str, bool] = {}         # whether NO_MINUTES and LOST_MINUTES are open, once looked at
        self._off = 0                            # drives and school runs planned and not listed, logged when it changes
        self.work = None                         # work_busy.WorkBusy, set by the caller: when work is busy
        self._work = None                        # work's answer as last put together
        self._work_ill: str | bool | None = None # the kind work's health item is open for, or False; None until looked at
        self._alone = 0                          # events left out by the App's mark alone, logged when the count changes
        self._marked: set = set()

    def look(self, now: datetime) -> None:
        try:
            self._look(now)
        except Exception as e:                   # noqa: BLE001: the sync goes on whatever happens here
            self._failed(now, type(e).__name__)

    def _asked(self, ask: Callable):
        """What `invites` says, or None. His days go whatever happens there: at worst with no buttons on them."""
        try:
            return ask() if self.invites else None
        except Exception as e:                   # noqa: BLE001
            self._missed = True
            if not self._shut:
                self._shut = True
                log.warning("his invitations are left off his site's calendar (%s)", type(e).__name__)
            return None

    def _invite(self) -> Callable:
        of = self._asked(lambda: self.invites.shown())
        return lambda src: self._asked(lambda: of(src)) if of else None

    def _failed(self, now: datetime, why: str) -> None:
        self._failed_at, self._since = now, self._since or now
        if not self._said:
            self._said = True
            log.warning("his days ahead aren't on their way to his site (%s); tried again quietly", why)

    def _look(self, now: datetime) -> None:
        sync, store = self.sync, self.sync.store
        # Here, on the sync's own thread, never the sender's: the store is the sync's.
        meant = store.mode() in (SHADOW, ACTIVE)
        if not meant:
            self._since = None               # nothing is meant to go: no failure is going on
        if self._since is None and self._ill is not False:
            store.clear_health(HEALTH)
            self._ill = False
        elif self._since is not None and now - self._since >= LASTING and not self._ill:
            sync._raise_once(Issue(HEALTH, "site", "His days ahead haven't reached his site for over half an hour.", now))
            self._ill = True
        if self._work_ill is None:
            # After a start: the kind an item left open was last said for, so the same reason is never told twice.
            item = store.health(WORK_HEALTH)
            self._work_ill = False if item is None or item.cleared_at else \
                next((kind for kind, said in WORK_SAID.items() if said == item.detail), "open")
        trouble = self.work.trouble(now) if self.work and meant else None
        if not trouble and self._work_ill and self.work and meant:
            # Open until a whole answer. Before the first try since a start nothing is known: it stays as it is.
            going = self.work.going()
            trouble = self._work_ill if going is None else going if going in WORK_SAID else None
        if trouble and trouble != self._work_ill:
            # One still open has its words changed in place and keeps its first time. The new reason is told once.
            store.raise_health(Issue(WORK_HEALTH, "site", WORK_SAID[trouble], now))
            if self._work_ill:
                store.untold(WORK_HEALTH)
            self._work_ill = trouble
        elif not trouble and self._work_ill is not False:
            store.clear_health(WORK_HEALTH)
            self._work_ill = False
        if self._going or _within(now, self._failed_at, AGAIN) or not meant:
            return
        late = not _within(now, self._sent_at, EVERY)
        plan, sources = sync.last_plan, sync.last_sources
        zone = ZoneInfo(sync.tz)
        day = now.astimezone(zone).date()
        # No day the sync didn't read: its read ends AHEAD from now, whatever DAYS says.
        days = max(1, min(DAYS, ((now + sync_engine.AHEAD).astimezone(zone).date() - day).days))
        work = self.work.latest(now, sync.tz, days) if self.work else (None, [])
        self._missed = False
        stamp = self._asked(lambda: self.invites.stamp()) or ""
        if plan is self._plan and day == self._day and stamp == self._stamp and not late and work == self._work:
            return
        cursors = {c: store.cursor(c) for c in CALENDARS}
        if plan is None:
            # The sync plans nothing until both calendars were read once: until then, what the one read holds.
            if not late or all(c and c.complete for c in cursors.values()):
                return
            plan, sources = sync.plan_now(now)
        read = {c: sync._read_at.get(c) or (datetime.fromisoformat(r.full_at) if r and r.full_at else None)
                for c, r in cursors.items()}
        raws = {c: store.source(c) for c in {c for c, _, _ in sync._unread_said}}
        lost = [(c, rid, _day_of(c, raws[c][rid].raw, zone) if rid in raws[c] else None)
                for c, rid, _ in sorted(sync._unread_said)]
        blocks = {c: store.owned_in(c, live_only=True) for c in CALENDARS}
        live = {k: row for rows in blocks.values() for k, row in rows.items()}
        off = planned_only(plan.wants, live)
        if off != self._off:
            log.info("his days ahead: %d drives, school runs or hours with the kids are planned and not on his calendar, so not listed", off)
            self._off = off
        body, bad = build(sources, plan.wants, lambda nowhere: self._read(read, nowhere), lost=lost, tz=sync.tz, now=now,
                          mine=self._mine(), me=self._me(), on=live.__contains__, held=live, days=days,
                          work=work, guest=self.work.address() if self.work else "",
                          invite=self._invite(),
                          alerts=self._alerts(plan.wants, sources, blocks[PERSONAL], now),
                          test=lambda key: sync.proof is not None and sync.proof.is_test_key(key, sources))
        self._shut = self._missed
        if self._missed:
            stamp = None                         # the next turn puts them together again, with the buttons back
        if len(self._marked) != self._alone:
            self._alone = len(self._marked)
            log.info("his days ahead: %d events are left out by the App's mark alone, with no record of them", self._alone)
        same = json.dumps({**body, "made": "", "read": [v if type(v) is int else v is not None for v in body["read"].values()]})
        if same == self._sent and not late:
            self._plan, self._day, self._work, self._stamp = plan, day, work, stamp
            return
        self._going = True

        def go() -> None:
            try:
                self.send(body)
                if self._said or self._sent_at is None or bad != self._bad:
                    log.info("his days ahead went to his site: %d events, %d couldn't be shown", len(body["events"]), bad)
                self._plan, self._day, self._sent, self._work, self._stamp = plan, day, same, work, stamp
                self._sent_at, self._failed_at, self._said, self._bad, self._since = now, None, False, bad, None
            except LinkError as e:
                self._failed(now, scrub.scrub(f"the link answered {e.code}") if e.code else "no answer")
            except Exception as e:               # noqa: BLE001
                self._failed(now, type(e).__name__)
            finally:
                self._going = False
        try:
            self.spawn(go)
        except BaseException:
            self._going = False
            raise

    def _alerts(self, wants: dict, sources: dict, blocks: dict, now: datetime) -> tuple[dict, datetime | None, int | None]:
        """The minutes of every event, school run and hour with the kids that are known, by key, when they were read, and
        his usual ones.
        A line that is a block of his has that block's. Any other Family event goes by its own block on Gmail, one that
        starts when it does; with none there he isn't alerted. One that fails has none, and the rest keep theirs. Never raises."""
        lost = []

        def of(raw: str | None, inst: str, start: datetime) -> int | None | str:
            try:
                return reminders.of(told, raw, inst, start)
            except Exception as e:           # noqa: BLE001
                lost.append(type(e).__name__)
                return reminders.UNKNOWN

        out: tuple[dict, datetime | None, int | None] = {}, None, None
        try:
            raws = self.sync.store.source(PERSONAL)
            raw = {rid: r.raw for rid, r in raws.items()}
            told = reminders.read(raw.get(reminders.ENTRY), now)
            self._say_mute(NO_MINUTES, NO_MINUTES_SAID, self._stopped(told, raw.get(reminders.ENTRY), now), now)
            if told is None:
                self._say_mute(LOST_MINUTES, LOST_MINUTES_SAID, False, now)
                return out
            found: dict[str, list] = {k: [] for k, s in sources.items() if s.cal == FAMILY}
            for key, s in sources.items():
                if s.cal == PERSONAL and isinstance(s.start, datetime):
                    # One he said No to is still listed for a while (invites.py): it alerts him no more.
                    found[key] = [None if s.partstat.upper() == "DECLINED" else
                                  of(raw.get(s.ext_id), s.inst, s.start)]
            for key, want in wants.items():
                if want.cal != PERSONAL or not isinstance(want.start, datetime):
                    continue
                n = of(raw.get(blocks[key].ext_id) if key in blocks else None, "", want.start)
                s = sources.get(want.source)
                if want.role in (SCHOOL_DROP, SCHOOL_PICK, KIDS):
                    found[key] = [n]
                elif want.role not in BLOCKS and s is not None and s.cal == FAMILY and s.start == want.start:
                    found[want.source].append(n)
            out = {k: min((n for n in ns if n is not None), default=None) for k, ns in found.items()
                    if reminders.UNKNOWN not in ns}, told.made, told.usual
        except Exception as e:               # noqa: BLE001: his days go all the same, with no minutes
            lost.append(type(e).__name__)
        try:
            if lost and not self._mute.get(LOST_MINUTES):
                log.warning("his days ahead: reminder minutes couldn't be worked out (%d, %s)", len(lost), lost[0])
            self._say_mute(LOST_MINUTES, LOST_MINUTES_SAID, bool(lost), now)
        except Exception as e:               # noqa: BLE001
            log.warning("his days ahead: a fault in the reminder minutes couldn't be put in health (%s)", type(e).__name__)
        return out

    def _stopped(self, told: reminders.Answer | None, entry: str | None, now: datetime) -> bool:
        """Whether the script answered once and doesn't any more. Its stopMinutes leaves the entry there and empty: that is
        no fault. An entry he deleted is back within 15 minutes, unless the script is down too: then its last answer's age says it."""
        ledger = self.sync.store.ledger
        last = ledger.get_meta(MINUTES_LAST) or ""
        if told is None and entry is None:
            return bool(last) and now - datetime.fromisoformat(last) > reminders.TRUST
        stopped = told is None and reminders.asked_for(entry)
        if not stopped and last != (made := told.made.isoformat() if told else ""):
            ledger.set_meta(MINUTES_LAST, made)
        return stopped

    def _say_mute(self, key: str, text: str, mute: bool, now: datetime) -> None:
        if mute and not self._mute.get(key):
            self.sync._raise_once(Issue(key, "site", text, now))
        elif not mute and self._mute.get(key) is not False:
            self.sync.store.clear_health(key)
        self._mute[key] = mute

    def _me(self) -> set:
        """His own addresses, lower-cased, without "mailto:". One that can't be read is none: the days go all the same."""
        out = set()
        for give in (lambda: [self.sync.address_fn()], self.me):
            try:
                out |= {str(a).strip().lower().removeprefix("mailto:") for a in give() if a}
            except Exception as e:           # noqa: BLE001
                log.debug("his days ahead: an address of his couldn't be read (%s)", type(e).__name__)
        return out

    def _read(self, read: dict, nowhere: set[str]) -> dict:
        """When each calendar was last read whole. One with an event that has no day has no such time, from the turn
        it came to the turn it reads again: it could be today, and the page counts a time as good for most of an hour.
        A read that fails changes nothing here: the events that can't be read are the ones the sync last found."""
        return {cal: None if cal in nowhere else at for cal, at in read.items()}

    def _mine(self) -> Callable:
        """Whether an event is one the App made from another: the blocks this sync owns, the old copiers' own rows, a
        copy he made by hand that they follow among them, or the App's mark on it. A date or an appointment the App
        wrote from his mail is his own and is shown: it has a block's kind of id, so it is known by the App's record
        of it or by its own mark, never by the id."""
        db = self.sync.ledger.db
        notes = {r["event_id"] for r in db.execute("SELECT event_id FROM mail_dates WHERE event_id!=''")}
        raws = self.sync.store.source(PERSONAL)

        def note(s) -> bool:
            if s.cal != PERSONAL or not s.ours:
                return False
            if s.ext_id in notes:
                return True
            try:
                private = (json.loads(raws[s.ext_id].raw).get("extendedProperties") or {}).get("private") or {}
                return private.get("harness") == google_cal.NOTE_MARK["harness"]
            except (KeyError, ValueError, TypeError, AttributeError):
                return False
        ids = {r.ext_id for c in CALENDARS for r in self.sync.store.owned_in(c, live_only=True).values()}
        ids |= {r["event_id"] for r in db.execute("SELECT event_id FROM family_gmail WHERE state='live'")}
        uids = {r["uid"] for r in db.execute("SELECT uid FROM family_copies WHERE state='live' AND uid!=''")}
        asked = {r["uid"] for r in db.execute("SELECT uid FROM family_adds")}
        self._marked = marked = set()
        # A block being written or taken off has a row that isn't live yet, or no id in it yet: known by its key's ids.
        known = {i for c in CALENDARS for r in self.sync.store.owned_in(c).values()
                 for i in (r.ext_id, sync_write.caldav_uid(r.key), sync_write.google_id(r.key, r.gen))}

        def mine(s) -> bool:
            if s.ext_id in ids or (s.cal == FAMILY and s.uid in uids):
                return True
            if s.ours and not note(s) and not (s.cal == FAMILY and s.uid in asked):
                if s.ext_id not in known and s.uid not in known:
                    marked.add(s.key)        # nothing but the mark or the kind of id says it is the App's
                return True
            return False
        return mine

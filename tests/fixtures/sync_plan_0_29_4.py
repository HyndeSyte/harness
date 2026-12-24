from __future__ import annotations
import hashlib
import math
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Callable
from zoneinfo import ZoneInfo
from . import family_copy
from .family_gmail import SCHOOL_WEEKS, school_horizon
from .drive import is_a_call, same_place
from .sync_model import ATTEND, CLS_ATTEND, CLS_KIDS, CLS_SCHOOL, CLS_UNKNOWN, COPY, DRIVE_BACK, DRIVE_THERE, FAMILY, IMPOSSIBLE, KIDS, MAYBE, PERSONAL, RUN_OFF, SCHOOL_DROP, SCHOOL_PICK, TRIP, UNCLASSIFIED, UNPLACED, Issue, Plan, Src, Want, want_key
NEAR_RUN = 180
DRIVE_ROUND = 15
ONLINE = 'online'
KIDS_TITLE = 'Busy (watching kids)'
ATTEND_TITLE = 'Busy (family)'
DROP_TITLE = 'Busy (school drop-off)'
PICK_TITLE = 'Busy (school pickup)'
THERE_TITLE = 'Busy (drive there)'
BACK_TITLE = 'Busy (drive back)'
MAYBE_TITLE = 'Maybe busy (family)'
_GOING = frozenset({'', 'ACCEPTED', 'TENTATIVE'})
_NOT_GOING = frozenset({'DECLINED', 'NEEDS-ACTION'})
_DAYS = ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')
_DAY = '(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*'
_HOURS = re.compile(f'\\s*((?:{_DAY})(?:\\s*-\\s*{_DAY})?(?:\\s*,\\s*{_DAY}(?:\\s*-\\s*{_DAY})?)*)\\s+(\\d{{1,2}}):(\\d{{2}})\\s*-\\s*(\\d{{1,2}}):(\\d{{2}})\\s*', re.I)
_UTC = timezone.utc

@dataclass(frozen=True)
class Cfg:
    name: str
    tz: str
    home: str
    work_days: frozenset[int]
    work_start: time
    work_end: time
    trip_miles: float = 100.0
    school_place: str = ''

def parse_work_hours(text: str) -> tuple[frozenset[int], time, time] | None:
    m = _HOURS.fullmatch((text or '').replace('–', '-'))
    if not m:
        return None
    days: set[int] = set()
    for part in m.group(1).split(','):
        ends = [_DAYS.index(d.strip().lower()[:3]) for d in part.split('-')]
        first, last = (ends[0], ends[-1])
        days.update(((first + i) % 7 for i in range((last - first) % 7 + 1)))
    h1, m1, h2, m2 = (int(m.group(i)) for i in range(2, 6))
    if h1 > 23 or h2 > 23 or m1 > 59 or (m2 > 59):
        return None
    start, end = (time(h1, m1), time(h2, m2))
    return (frozenset(days), start, end) if end > start else None

@dataclass
class World:
    personal: list[Src]
    family: list[Src]
    classes: dict[str, str]
    exceptions: frozenset[tuple[str, str, str]]
    cfg: Cfg
    now: datetime
    kept: frozenset[str] = frozenset()
    held: frozenset[str] = frozenset()
EVENT, DROP, PICK = ('event', 'drop', 'pick')
_ORDER = {DROP: 0, EVENT: 1, PICK: 2}
_RUN_ROLE = {DROP: SCHOOL_DROP, PICK: SCHOOL_PICK}
_RUN_LEG = {DROP: 'drop', PICK: 'pick'}
_FAIL = -1

@dataclass
class _Stop:
    kind: str
    start: datetime
    end: datetime
    place: str
    src: Src
    what: str
    there: int = _FAIL
    back: int = _FAIL
    floor: datetime | None = None
    since: datetime | None = None
    cap: datetime | None = None
    split: bool = False
    rest: list[tuple[str, str, datetime, datetime]] = field(default_factory=list)

    def sort_key(self):
        return (self.start, _ORDER[self.kind], self.end, self.src.key)

def plan(world: World, *, drive: Callable[[str, str], float | None], place: Callable[[str], str | None]) -> Plan:
    cfg = world.cfg
    zone = ZoneInfo(cfg.tz)
    out = Plan()
    personal = sorted(world.personal, key=_src_order)
    family = sorted(world.family, key=_src_order)
    issues = _Issues(out, world.now, zone)
    trip_days = _copies(out, personal, cfg, zone, world.kept)
    _family_blocks(out, issues, family, world.classes, cfg, zone)
    at_home: dict[date, list[tuple[datetime, datetime, Src]]] = {}
    stops = _stops(issues, personal, family, world, zone, trip_days, place, at_home)
    busy = _busy(personal, family, world.classes, stops)
    for day in sorted(stops):
        his = [s for s in stops[day] if s.kind == EVENT or not ((_RUN_ROLE[s.kind], _day(s.src.start, zone), s.src.key) in world.exceptions or _in_the_way(s, busy, cfg.home, drive))]
        his = _one_run_at_a_time(sorted(his, key=_Stop.sort_key), issues, drive)
        _chain(his, issues, cfg.home, drive, at_home.get(day, []))
        for stop in his:
            _legs(out, stop, zone)
    if world.exceptions:
        out.wants = {k: w for k, w in out.wants.items() if w.role in (COPY, TRIP) or (w.role, w.day, w.source) not in world.exceptions}
    if world.held:
        out.held = frozenset(world.held)
        out.wants = {k: w for k, w in out.wants.items() if not out.holds(w.source)}
    out.wants = dict(sorted(out.wants.items()))
    out.issues = dict(sorted(out.issues.items()))
    return out

def _copies(out: Plan, personal: list[Src], cfg: Cfg, zone: ZoneInfo, kept: frozenset[str]=frozenset()) -> set[date]:
    sources = [s for s in personal if not s.ours and (not s.cancelled) and (not s.transparent) and (s.partstat.upper() not in _NOT_GOING)]
    by_copy = {family_copy._key(s.occurrence()): s for s in sources}
    planned = family_copy.plan([s.occurrence() for s in sources], cfg.name or 'x', cfg.tz)
    away: set[date] = set()
    for copy_key in sorted(planned):
        fw = planned[copy_key]
        src = by_copy[copy_key]
        if fw.word == family_copy.TRIP:
            day = fw.start
            while day < fw.end:
                away.add(day)
                day += timedelta(days=1)
        if not cfg.name:
            continue
        role = TRIP if fw.word == family_copy.TRIP else COPY
        key = want_key(role, src.key)
        if fw.quiet and key not in kept and (copy_key not in kept):
            continue
        all_day = not isinstance(fw.start, datetime)
        start, end = (fw.start, fw.end) if all_day else (_utc(fw.start, zone), _utc(fw.end, zone))
        out.wants[key] = Want(FAMILY, key, role, fw.title, start, end, all_day, src.key, _day(fw.start, zone))
    return away

def _family_blocks(out: Plan, issues: '_Issues', family: list[Src], classes: dict[str, str], cfg: Cfg, zone: ZoneInfo) -> None:
    for src in family:
        if not _timed(src):
            continue
        cls = classes.get(src.key, CLS_UNKNOWN)
        day = _day(src.start, zone)
        if cls == CLS_ATTEND:
            key = want_key(ATTEND, src.key)
            out.wants[key] = Want(PERSONAL, key, ATTEND, ATTEND_TITLE, _utc(src.start, zone), _utc(src.end, zone), False, src.key, day)
        elif cls in (CLS_KIDS, CLS_UNKNOWN):
            span = _work_overlap(src, cfg, zone)
            if span is None:
                continue
            role, title = (KIDS, KIDS_TITLE) if cls == CLS_KIDS else (MAYBE, MAYBE_TITLE)
            key = want_key(role, src.key)
            out.wants[key] = Want(PERSONAL, key, role, title, span[0], span[1], False, src.key, day)
            if cls == CLS_UNKNOWN:
                issues.add(UNCLASSIFIED, src, f"{_name(src)} on {_at(src.start, zone)} isn't sorted yet, so it shows as maybe busy.")

def _work_overlap(src: Src, cfg: Cfg, zone: ZoneInfo) -> tuple[datetime, datetime] | None:
    start, end = (_utc(src.start, zone), _utc(src.end, zone))
    first = start.astimezone(zone)
    if (end - timedelta(microseconds=1)).astimezone(zone).date() != first.date() or first.weekday() not in cfg.work_days:
        return None
    d = first.date()
    open_ = _utc(datetime.combine(d, cfg.work_start, zone), zone)
    close = _utc(datetime.combine(d, cfg.work_end, zone), zone)
    lo, hi = (max(start, open_), min(end, close))
    return (lo, hi) if lo < hi else None

def _stops(issues: '_Issues', personal: list[Src], family: list[Src], world: World, zone: ZoneInfo, trip_days: set[date], place: Callable[[str], str | None], at_home: dict[date, list[tuple[datetime, datetime, Src]]]) -> dict[date, list[_Stop]]:
    cfg, classes = (world.cfg, world.classes)
    until = school_horizon(world.now, cfg.tz)
    monday = datetime.combine(until.date() - timedelta(weeks=SCHOOL_WEEKS), time(0), zone)
    days: dict[date, list[_Stop]] = {}

    def add(kind: str, src: Src, start: datetime, end: datetime, where: str | None, what: str) -> None:
        if where is None:
            issues.add(UNPLACED, src, f"No drive time for {what} on {_at(src.start, zone)}: the place isn't known yet.")
            return
        if where == ONLINE:
            return
        if same_place(where, cfg.home):
            if kind == EVENT:
                at_home.setdefault(_local(start, zone).date(), []).append((_utc(start, zone), _utc(end, zone), src))
            return
        days.setdefault(_local(start, zone).date(), []).append(_Stop(kind, start.astimezone(_UTC), end.astimezone(_UTC), where, src, what))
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
            runs = [kind for kind in (DROP, PICK) if _utc(src.start, zone) >= _utc(monday, zone) or want_key(_RUN_ROLE[kind], src.key, _RUN_LEG[kind]) in world.kept]
            if not runs:
                continue
            where = place(src.location.strip()) if src.location.strip() else None
            if where in (None, ONLINE):
                where = cfg.school_place.strip() or None
            if DROP in runs:
                add(DROP, src, src.start, src.start, where, 'the school drop-off')
            if PICK in runs:
                add(PICK, src, src.end, src.end, where, 'the school pickup')
    return days

def _busy(personal: list[Src], family: list[Src], classes: dict[str, str], stops: dict[date, list[_Stop]]) -> list[tuple[datetime, datetime, str]]:
    places = {s.src.key: s.place for day in stops.values() for s in day if s.kind == EVENT}
    his = [s for s in personal if _timed(s) and s.partstat.upper() in _GOING]
    his += [s for s in family if _timed(s) and classes.get(s.key, CLS_UNKNOWN) == CLS_ATTEND]
    return [(_utc(s.start, _UTC), _utc(s.end, _UTC), places.get(s.key, '')) for s in his]

def _in_the_way(run: _Stop, busy: list[tuple[datetime, datetime, str]], home: str, drive: Callable[[str, str], float | None]) -> bool:
    at = run.start
    for start, end, where in busy:
        if where and same_place(where, run.place):
            continue
        if start <= at < end:
            return True
        if end <= at:
            gap, legs = ((at - end).total_seconds() / 60, (where or home, run.place))
        elif where:
            gap, legs = ((start - at).total_seconds() / 60, (run.place, where))
        else:
            continue
        if gap >= NEAR_RUN:
            continue
        need = drive(*legs)
        if isinstance(need, (int, float)) and need > gap:
            return True
    return False

def _one_run_at_a_time(stops: list[_Stop], issues: '_Issues', drive: Callable[[str, str], float | None]) -> list[_Stop]:
    out: list[_Stop] = []
    last: _Stop | None = None
    for stop in stops:
        if stop.kind != EVENT:
            if last is not None and (not same_place(last.place, stop.place)):
                gap, need = ((stop.start - last.end).total_seconds() / 60, drive(last.place, stop.place))
                if isinstance(need, (int, float)) and need > gap:
                    issues.run_off(stop, last, need, gap)
                    continue
            last = stop
        out.append(stop)
    return out

def _chain(stops: list[_Stop], issues: '_Issues', home: str, drive: Callable[[str, str], float | None], at_home: list[tuple[datetime, datetime, Src]]=()) -> None:

    def lookup(origin: str, dest: str) -> float | None:
        found = drive(origin, dest)
        return float(found) if isinstance(found, (int, float)) and found >= 0 else None

    def unknown(stop: _Stop) -> None:
        issues.add(UNPLACED, stop.src, f"No drive time for {stop.what} on {issues.at(stop.src.start)}: the drive time isn't known yet.")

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
        issues.add(IMPOSSIBLE, stop.src, f'No time to get to {stop.what} on {issues.at(stop.src.start)}: the drive from {prev.what} takes {math.ceil(minutes)} minutes, and there {_minutes_between(gap)}.')

    def inside(lo: datetime | None, hi: datetime | None) -> list[tuple[datetime, datetime, Src]]:
        return sorted((x for x in at_home if (lo is None or lo <= x[0]) and x[0] < x[1] and (hi is None or x[1] <= hi)), key=lambda x: (x[0], x[2].key))

    def back_by(stop: _Stop, minutes: float, busy: list, until: datetime | None=None) -> datetime:
        first, _, src = busy[0]
        to_it, end = ((first - stop.end).total_seconds() / 60, stop.end + timedelta(minutes=math.ceil(minutes)))
        stop.cap = first
        if to_it < minutes:
            issues.add(IMPOSSIBLE, src, f'No time to get home for {_name(src)} on {issues.at(src.start)}: the drive from {stop.what} takes {math.ceil(minutes)} minutes, and there {_minutes_between(to_it)}.')
            stop.rest += [(DRIVE_BACK, _leg(stop, 'back', after), s, e) for s, e, after, _ in _clear(first, end if until is None else min(end, until), busy)]
        return max(first, end)

    def there_from(stop: _Stop, minutes: float, busy: list, since: datetime | None=None) -> datetime:
        last = max((e for _, e, _ in busy))
        from_it, start = ((stop.start - last).total_seconds() / 60, stop.start - timedelta(minutes=math.ceil(minutes)))
        if from_it < minutes:
            issues.add(IMPOSSIBLE, stop.src, f'No time to get to {stop.what} on {issues.at(stop.start)}: the drive from home takes {math.ceil(minutes)} minutes, and there {_minutes_between(from_it)}.')
            start = start if since is None else max(start, since)
            stop.rest += [(DRIVE_THERE, _leg(stop, 'there', then), s, e) for s, e, _, then in _clear(start, last, busy)]
        return last
    prev: _Stop | None = None
    for stop in stops:
        if prev is None:
            home_out, busy = (lookup(home, stop.place), inside(None, stop.start))
            from_home(stop, home_out)
            if busy and home_out is not None:
                stop.floor = there_from(stop, home_out, busy)
            prev = stop
            continue
        gap = (stop.start - prev.end).total_seconds() / 60
        here = same_place(prev.place, stop.place)
        home_back, home_out = (lookup(prev.place, home), lookup(home, stop.place))
        round_trip = None if home_back is None or home_out is None else home_back + home_out
        busy = inside(prev.end, stop.start)
        no_home = round_trip is None and max(home_back or 0, home_out or 0) > gap
        if gap < 0:
            straight = 0.0 if here else lookup(prev.place, stop.place)
            stop.there, stop.back = (0 if here else _FAIL, 0)
            if straight is None:
                unknown(stop)
            elif not here:
                too_far(stop, straight, gap)
            if stop.end < prev.end:
                continue
            prev.back = 0
        elif here and (round_trip is None or gap < round_trip):
            prev.back, stop.there = (0, 0)
            if busy and round_trip is not None:
                src = busy[0][2]
                issues.add(IMPOSSIBLE, src, f'No time to get home for {_name(src)} on {issues.at(src.start)}: the drive home from {prev.what} and back to {stop.what} takes {math.ceil(round_trip)} minutes, and there {_minutes_between(gap)}.')
        elif no_home and (not busy) and _fits((straight := lookup(prev.place, stop.place)), gap):
            prev.back, stop.there, stop.since = (0, _round(straight), prev.end)
        elif round_trip is None:
            to_home(prev, home_back)
            from_home(stop, home_out)
            prev.cap, stop.floor = (stop.start, prev.end)
            if busy and home_back is not None:
                back_by(prev, home_back, busy, stop.start)
            elif busy:
                stop.floor = there_from(stop, home_out, busy, prev.end) if home_out is not None else prev.end
            elif no_home:
                leg = f'home from {prev.what}' if home_out is None else 'from home'
                issues.add(IMPOSSIBLE, stop.src, f'No time to go home before {stop.what} on {issues.at(stop.start)}: the drive {leg} takes {math.ceil(home_back or home_out)} minutes, and there {_minutes_between(gap)}.')
        elif gap >= _round(home_back) + _round(home_out):
            prev.back, stop.there = (_round(home_back), _round(home_out))
            if busy:
                back_by(prev, home_back, busy)
                stop.floor = there_from(stop, home_out, busy)
        else:
            tight = gap >= round_trip
            straight = 0.0 if here else lookup(prev.place, stop.place)
            if busy and (tight or _fits(straight, gap)):
                last = max((e for _, e, _ in busy))
                stop.there, stop.since = (_round(home_out), there_from(stop, home_out, busy, back_by(prev, home_back, busy, last)))
                prev.back, prev.split = (max(0, math.ceil((prev.cap - prev.end).total_seconds() / 60)), True)
            elif tight and (not _fits(straight, gap)):
                prev.back, stop.there = (_round(home_back), _round(home_out))
                prev.cap = stop.start
            elif straight is None:
                prev.back = 0
                unknown(stop)
            elif gap < straight:
                prev.back = 0
                too_far(stop, straight, gap)
            else:
                prev.back, stop.there = (0, _round(straight))
                stop.since = prev.end
        if prev.back > 0 and stop.since is None:
            floor = prev.end + timedelta(minutes=prev.back)
            floor = floor if prev.cap is None else min(floor, prev.cap)
            stop.floor = floor if stop.floor is None else max(stop.floor, floor)
        prev = stop
    if prev is not None:
        home_back, busy = (lookup(prev.place, home), inside(prev.end, None))
        to_home(prev, home_back)
        if busy and home_back is not None:
            back_by(prev, home_back, busy)

def _clear(lo: datetime, hi: datetime, busy: list[tuple[datetime, datetime, Src]]) -> list[tuple]:
    out, after = ([], None)
    for s, e, src in busy:
        if lo < min(s, hi):
            out.append((lo, min(s, hi), after, src))
        if e > lo:
            lo, after = (e, src)
    return out + [(lo, hi, after, None)] if lo < hi else out

def _leg(stop: _Stop, way: str, beside: Src) -> str:
    return f'{stop.kind}-{way}-{hashlib.sha256(beside.key.encode()).hexdigest()[:8]}'

def _legs(out: Plan, stop: _Stop, zone: ZoneInfo) -> None:
    src, day = (stop.src, _day(stop.src.start, zone))

    def put(role: str, leg: str, title: str, start: datetime, end: datetime) -> None:
        if end > start:
            key = want_key(role, src.key, leg)
            out.wants[key] = Want(PERSONAL, key, role, title, start.astimezone(_UTC), end.astimezone(_UTC), False, src.key, day)

    def before(at: datetime, minutes: int) -> datetime:
        if stop.since is not None:
            return stop.since
        start = at - timedelta(minutes=minutes)
        return max(start, stop.floor) if stop.floor is not None else start

    def after(at: datetime, minutes: int) -> datetime:
        end = at + timedelta(minutes=minutes)
        return max(at, min(end, stop.cap)) if stop.cap is not None else end
    if stop.kind == EVENT or stop.there != _FAIL or stop.split:
        for role, leg, start, end in stop.rest:
            put(role, leg, THERE_TITLE if role == DRIVE_THERE else BACK_TITLE, start, end)
    if stop.kind == EVENT:
        if stop.there > 0 or (stop.since is not None and stop.there != _FAIL):
            put(DRIVE_THERE, 'there', THERE_TITLE, before(stop.start, stop.there), stop.start)
        if stop.back > 0:
            put(DRIVE_BACK, 'back', BACK_TITLE, stop.end, after(stop.end, stop.back))
    elif stop.there == _FAIL:
        if stop.split and stop.back > 0:
            moment = stop.start if stop.kind == DROP else stop.end
            put(_RUN_ROLE[stop.kind], _RUN_LEG[stop.kind], DROP_TITLE if stop.kind == DROP else PICK_TITLE, moment, after(moment, stop.back))
    elif stop.kind == DROP:
        put(SCHOOL_DROP, 'drop', DROP_TITLE, before(stop.start, stop.there), after(stop.start, max(0, stop.back)))
    elif stop.back != _FAIL or stop.since is not None:
        put(SCHOOL_PICK, 'pick', PICK_TITLE, before(stop.end, stop.there), after(stop.end, max(0, stop.back)))

class _Issues:

    def __init__(self, out: Plan, now: datetime, zone: ZoneInfo):
        self.out, self.now, self.zone = (out, now, zone)

    def at(self, when) -> str:
        return _at(when, self.zone)

    def add(self, kind: str, src: Src, detail: str) -> None:
        due = _aware(src.start, self.zone)
        if _utc(due, self.zone) <= _utc(self.now, self.zone):
            return
        key = f'{kind}|{src.key}'
        self.out.issues.setdefault(key, Issue(key, kind, detail, due))

    def run_off(self, run: _Stop, first: _Stop, need: float, gap: float) -> None:
        if run.start <= _utc(self.now, self.zone):
            return
        what = {DROP: 'drop-off', PICK: 'pickup'}
        key = f'{RUN_OFF}|{run.src.key}|{_RUN_LEG[run.kind]}'
        self.out.issues[key] = Issue(key, RUN_OFF, f"I left one school run off your calendar: the {what[run.kind]} for {_name(run.src)} on {self.at(run.start)}. It's too close to the {what[first.kind]} for {_name(first.src)} at {_clock(first.start, self.zone)}: the drive between them takes {math.ceil(need)} minutes, and there {_minutes_between(gap)}.", _aware(self.now, self.zone))

def _src_order(src: Src):
    return (src.key, _utc(src.start, _UTC), _utc(src.end, _UTC), src.title, src.location, src.ext_id)

def _timed(src: Src) -> bool:
    return not src.ours and (not src.cancelled) and (not src.transparent) and (not src.all_day) and isinstance(src.start, datetime) and _after_utc(src.end, src.start)

def _goes(src: Src) -> bool:
    return not src.ours and (not src.cancelled) and (not src.transparent) and (not src.all_day) and isinstance(src.start, datetime) and _after_utc(src.end, src.start) and (src.partstat.upper() in _GOING) and bool(src.location.strip()) and (not is_a_call(src.title, src.location))

def _after_utc(end, start) -> bool:
    if isinstance(end, datetime) and isinstance(start, datetime):
        return _utc(end, _UTC) > _utc(start, _UTC)
    return end > start

def _fits(minutes: float | None, gap: float) -> bool:
    return minutes is not None and minutes <= gap

def _round(minutes: float) -> int:
    return max(0, math.ceil(minutes / DRIVE_ROUND - 1e-09) * DRIVE_ROUND)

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
    return ' '.join(src.title.split()) or 'an event'

def _at(when, zone: ZoneInfo) -> str:
    local = _local(when, zone) if isinstance(when, datetime) else None
    if local is None:
        return f'{when:%a %b} {when.day}'
    return f'{local:%a %b} {local.day} at {_clock(when, zone)}'

def _clock(when: datetime, zone: ZoneInfo) -> str:
    local = _local(when, zone)
    return f"{local.hour % 12 or 12}:{local:%M} {('PM' if local.hour >= 12 else 'AM')}"

def _minutes_between(gap: float) -> str:
    if gap <= 0:
        return 'is no time between'
    n = math.floor(gap)
    return f"{('is' if n == 1 else 'are')} {n} minute{('' if n == 1 else 's')} between"

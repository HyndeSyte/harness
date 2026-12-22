"""The one sync's readers (ONESYNC.md, Reading): what changed on his Gmail calendar (Google's sync
token) and on Family (iCloud's ctag and sync-collection), and the occurrences the stored view of each
gives over the horizon.

A read never takes what it didn't see as gone. The only removals are Google's own tombstones (a
cancelled series or one-off) and the 404s in iCloud's sync report; a full read stands for the whole
calendar and replaces the view. Anything short of a clean answer to every request is
`complete=False`: the caller keeps its old view and cursor, and deletes nothing for that calendar.

The store (sync_store.py) keeps the materialized view per calendar: one row per resource (a Google
event id, or a Family event's href path) with its raw text (Google's JSON, or the whole .ics) and
ETag. `apply` turns a view and a Read into the next view; `expand_personal` and `expand_family` turn
a view into occurrences (sync_model.Src).

Reads only. Nothing here writes to a calendar or the ledger, or reads the clock.
"""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from . import caldav, google_cal, ical
from .scrub import scrub
from .sync_model import FAMILY, PERSONAL, Src

log = logging.getLogger(__name__)

MAX_PAGES = 400                       # Google pages of up to 2500 events, at most, in one read
OURS_MARKS = frozenset({"family_gmail", "onesync"})   # derived blocks only: his asked-for adds (cm) and mail dates are his own
_OURS_GOOGLE_ID = re.compile(r"(hb|hs)[0-9a-v]{32}")               # a date from his mail has an "hb" id too: its mark tells
_OUR_SYNC_ID = re.compile(r"hs[0-9a-v]{32}")                       # sync_write's Google ids
# Family: derived copies only (family_copy.py and family_add.py, sync_write.py). An event he asked the App to
# add (calendar_change.py, "hm-") is his own, a source like any other on Family, as "cm" is on Google.
OURS_UID_PREFIXES = caldav.COPY_UIDS
TEST_MARK = "X-HARNESS-SMOKE"         # calendar_change's test events of the check after installing: never a source
ANSWERS = {"accepted": "ACCEPTED", "declined": "DECLINED", "tentative": "TENTATIVE",
           "needsaction": "NEEDS-ACTION"}


@dataclass
class Read:
    """One read of one calendar.

    `upserts`: resource id -> (etag, raw text). For Google every item that isn't a removal, including
    a cancelled changed day of a series (it carries `recurringEventId`): that removes one day, and the
    expansion needs it in the view to know. `removed`: proven removals only (a cancelled Google series
    or one-off; an href iCloud's sync report or multiget answered 404). `full`: this read is the whole
    calendar, so the view becomes `upserts` and nothing else. `cursor`: what to store when complete;
    an incomplete read gives back the cursor it was given. `rebuilt`: a full read made because the
    stored token was refused (Google 410, iCloud valid-sync-token). `tombstones`: the raw text of
    Google's removals, so an own block deleted by hand can be told by its mark too (our_tombstones)."""
    cal: str
    complete: bool
    full: bool
    upserts: dict[str, tuple[str, str]] = field(default_factory=dict)
    removed: set[str] = field(default_factory=set)
    cursor: dict = field(default_factory=dict)
    unchanged: bool = False
    why: str = ""
    rebuilt: bool = False
    tombstones: dict[str, str] = field(default_factory=dict)

    @property
    def changed(self) -> set[str]:
        return set(self.upserts)


def apply(view: dict[str, str], read: Read) -> dict[str, str]:
    """The view after this read (resource id -> raw text). An incomplete read changes nothing. A full
    read is the whole view. A delta changes it in place, and a removal drops the entry rather than
    keeping a marker: an absent series expands to nothing. For Google a removed series also drops its
    changed days, so none of them is left standing alone (Google needn't send each one's tombstone)."""
    if not read.complete:
        return dict(view)
    out = {} if read.full else dict(view)
    for rid, (_, raw) in read.upserts.items():
        out[rid] = raw
    for rid in read.removed:
        out.pop(rid, None)
    if read.cal == PERSONAL and read.removed:
        for rid, raw in list(out.items()):
            master = _json(raw).get("recurringEventId")
            if master and master in read.removed:
                del out[rid]
    return out


def _json(raw: str) -> dict:
    try:
        found = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return found if isinstance(found, dict) else {}


# -- Personal: Google ---------------------------------------------------------------------------

def _google_why(outcome) -> str:
    return {"no_key": "Google isn't set up",
            "auth": "Google refused the service account key",
            "denied": google_cal.DENIED}.get(outcome.kind, "Google couldn't be read")


def read_personal(google, address: str, cursor: dict, *, full: bool = False) -> Read:
    """His Gmail calendar: everything (no token, or `full`), or what changed since the stored token.
    A token Google calls too old (410) gives a full read, `rebuilt`."""
    old = dict(cursor or {})
    token = None if full else (str(old.get("token") or "") or None)
    read = _personal_pass(google, address, token, old)
    if read is None:                       # 410: the stored view is rebuilt from a whole read
        read = _personal_pass(google, address, None, old)    # never None: no token to refuse
        read.rebuilt = read.complete
    return read


def _failed(cal: str, full: bool, cursor: dict, why: str) -> Read:
    return Read(cal, False, full, cursor=dict(cursor), why=why)


def _personal_pass(google, address: str, token: str | None, old: dict) -> Read | None:
    """One read to the end of its pages. None when Google says the token is too old."""
    full = token is None
    upserts: dict[str, tuple[str, str]] = {}
    removed: set[str] = set()
    tombs: dict[str, str] = {}
    following = None
    for _ in range(MAX_PAGES):
        outcome, page = google.events_page(address, sync_token=token, page_token=following)
        if outcome.kind == "gone" and token:
            return None
        if outcome.kind != "ok" or not isinstance(page, dict):
            return _failed(PERSONAL, full, old, _google_why(outcome))
        items = page.get("items") or []
        if not isinstance(items, list):
            return _failed(PERSONAL, full, old, "Google's answer couldn't be read")
        for item in items:
            rid = item.get("id") if isinstance(item, dict) else None
            if not isinstance(rid, str) or not rid:
                return _failed(PERSONAL, full, old, "Google's answer couldn't be read")
            raw = json.dumps(item, sort_keys=True, separators=(",", ":"))
            if item.get("status") == "cancelled" and not item.get("recurringEventId"):
                removed.add(rid)
                tombs[rid] = raw
                upserts.pop(rid, None)
            else:
                upserts[rid] = (str(item.get("etag") or ""), raw)
                removed.discard(rid)
                tombs.pop(rid, None)
        following = page.get("nextPageToken")
        if not following:
            new = page.get("nextSyncToken")
            if not isinstance(new, str) or not new:
                return _failed(PERSONAL, full, old, "Google's answer couldn't be read")
            return Read(PERSONAL, True, full, upserts, removed, {"token": new, "ctag": ""},
                        unchanged=not full and not upserts and not removed, tombstones=tombs)
    return _failed(PERSONAL, full, old, "Google's answer was longer than it should ever be")


def our_tombstones(read: Read) -> set[str]:
    """The ids of the one sync's own Google blocks this read shows deleted: by id (a tombstone can
    carry nothing else), or by the onesync mark when it kept one. The engine records an exception
    for each that it still owns as live."""
    if read.cal != PERSONAL or not read.complete:
        return set()
    out = set()
    for rid in read.removed:
        private = (_json(read.tombstones.get(rid, "")).get("extendedProperties") or {}).get("private") or {}
        if _OUR_SYNC_ID.fullmatch(rid) or (isinstance(private, dict) and private.get("harness") == "onesync"):
            out.add(rid)
    return out


def _when(part: dict, zone: ZoneInfo) -> datetime | date:
    """A Google start or end: a date, or a time in the event's own zone (so a repeat keeps its wall
    clock across a change of clocks)."""
    if "dateTime" in part:
        t = datetime.fromisoformat(str(part["dateTime"]).replace("Z", "+00:00"))
        if t.tzinfo is None:
            raise ValueError("no offset")
        return t.astimezone(zone)
    return date.fromisoformat(str(part["date"]))


def _zone_of(part: dict, local: ZoneInfo) -> ZoneInfo:
    name = part.get("timeZone")
    if not name:
        return local
    try:
        return ZoneInfo(ical.WINDOWS_TZ.get(name, name))
    except (ZoneInfoNotFoundError, ValueError):
        raise ical.Unreadable(f"time zone {name!r}") from None


def _marks(*events: dict) -> set[str]:
    """Who made it, by the mark this App writes on everything it puts on his Gmail."""
    said = ((e.get("extendedProperties") or {}).get("private") for e in events)
    return {str(p.get("harness") or "") for p in said if isinstance(p, dict)}


def _smoke(*events: dict) -> bool:
    said = ((e.get("extendedProperties") or {}).get("private") for e in events)
    return any(isinstance(p, dict) and google_cal.SMOKE_PROP in p for p in said)


def _ours_google(*events: dict) -> bool:
    """Something this App derived (a block, a drive) or its check after installing put there (google_cal.SMOKE_PROP),
    so nothing is derived from it, by the mark on it or its series.
    A date from his mail is his only by its own mark, with neither a derived one nor the sync's id: one of our ids
    with no mark left on it is taken for ours."""
    marks = _marks(*events)
    ids = {str(e.get(k) or "") for e in events for k in ("id", "recurringEventId")}
    if marks & OURS_MARKS or _smoke(*events) or any(_OUR_SYNC_ID.fullmatch(i) for i in ids):
        return True
    return google_cal.NOTE_MARK["harness"] not in marks and any(_OURS_GOOGLE_ID.fullmatch(i) for i in ids)


def _partstat(e: dict) -> str:
    for a in e.get("attendees") or []:
        if isinstance(a, dict) and a.get("self"):
            said = str(a.get("responseStatus") or "")
            return ANSWERS.get(said.lower(), said.upper())
    return ""


def _said_kind(e: dict, whose: dict) -> str:
    """The mark on a day off he asked for or on a date from his mail, else Google's own type of event."""
    if google_cal.NOTE_MARK["harness"] in _marks(e, whose):
        return google_cal.NOTE_MARK["harness"]
    private = (e.get("extendedProperties") or {}).get("private") or {}
    return google_cal.DAY_OFF if private.get(google_cal.KIND) == google_cal.DAY_OFF else str(e.get("eventType") or "")


def _private(*events: dict) -> dict[str, bool]:
    """Marked private on the event or its series, or put there from his mail, by Google or by this App (Src's three
    fields)."""
    marked = any(e.get("visibility") in ("private", "confidential") for e in events)
    mail = any(e.get("eventType") == "fromGmail" for e in events) or google_cal.NOTE_MARK["harness"] in _marks(*events)
    return {"private": marked or mail, "marked": marked, "mail": mail}


def _overlaps(s, e, start: datetime, end: datetime, local: ZoneInfo) -> bool:
    if isinstance(s, datetime):
        # In UTC: two times in one zone compare by wall clock, wrong in the hour repeated in the fall.
        s, e, start, end = (x.astimezone(timezone.utc) for x in (s, e, start, end))
        if e == s:
            return start <= s < end
        return s < end and e > start
    return s < end.astimezone(local).date() and e > start.astimezone(local).date()


def _instances(m: dict, start: datetime, end: datetime, local: ZoneInfo):
    """A series' starts that might touch the window, from its RRULE, RDATE and EXDATE lines, and how
    long each lasts. ical.Unreadable when it can't be placed with confidence."""
    zone = _zone_of(m["start"], local)
    s0, e0 = _when(m["start"], zone), _when(m["end"], zone)
    if isinstance(s0, datetime) != isinstance(e0, datetime):
        raise ical.Unreadable("mixed times")
    dur = e0 - s0
    rules, extra, ex = [], [], set()
    for line in m.get("recurrence") or []:
        prop = ical.parse_line(str(line))
        if prop is None:
            raise ical.Unreadable("a repeat line")
        if prop.name == "RRULE":
            rules.append(ical.parse_rrule(prop.value))
        elif prop.name in ("EXDATE", "RDATE"):
            if prop.params.get("VALUE", "").upper() == "PERIOD":
                raise ical.Unreadable("RDATE period")
            for v in prop.value.split(","):
                when = ical.parse_when(ical.Prop(prop.name, prop.params, v), zone)
                if isinstance(when, datetime) != isinstance(s0, datetime):
                    raise ical.Unreadable("a repeat date of another kind")
                if prop.name == "EXDATE":
                    ex.add(ical._key(when))
                else:
                    extra.append(when)
        else:
            raise ical.Unreadable(prop.name)
    if len(rules) > 1 or not (rules or extra):
        raise ical.Unreadable("several RRULEs, or none")
    last = end.astimezone(local).date() + timedelta(days=1)
    span = dur.days + 2 if dur > timedelta(0) else 2
    skip_before = start.astimezone(local).date() - timedelta(days=span)
    if rules:
        found = list(ical.expand(s0, rules[0], window_end_date=last, default=zone, exdates=ex,
                                 skip_before=skip_before))
    else:
        found = [s0] if ical._key(s0) not in ex else []
    keys = {ical._key(x) for x in found}
    for when in extra:
        if ical._key(when) not in ex and ical._key(when) not in keys:
            found.append(when)
            keys.add(ical._key(when))
    return found, dur


def expand_personal(view: dict[str, str], address: str, start: datetime, end: datetime, tz: str,
                    *, unreadable: set[str] | None = None, reasons: dict[str, str] | None = None) -> list[Src]:
    """Every occurrence of his Gmail calendar in [start, end): a series expanded here, a changed day
    in place of the day it changed (by its original start, so a moved day keeps its key), a cancelled
    changed day removing its day. A changed day whose series isn't in the view stands alone (he can be
    asked to one day of someone's series). Types the feed leaves out (google_cal.KEPT_TYPES) are left
    out. Ids that couldn't be read are added to `unreadable`, when given, and why to `reasons` (then the
    caller says so, once per change: nothing is logged here)."""
    local = ZoneInfo(tz)
    quiet = unreadable is not None
    unread = unreadable if unreadable is not None else set()
    why = reasons if reasons is not None else {}

    def mark(rid: str, reason: str) -> None:
        unread.add(rid)
        why.setdefault(rid, reason)
    masters: dict[str, dict] = {}
    changes: dict[str, dict[str, dict]] = {}
    singles: list[dict] = []
    for rid in sorted(view):
        e = _json(view[rid])
        if not e.get("id"):
            mark(rid, "no event id")
            continue
        if e.get("recurringEventId"):
            try:
                original = _when(e["originalStartTime"], _zone_of(e["originalStartTime"], local))
            except (KeyError, TypeError, ValueError, AttributeError, ical.Unreadable) as exc:
                mark(rid, "its original start: " + scrub(exc))
                continue
            changes.setdefault(str(e["recurringEventId"]), {})[ical._key(original)] = e
        elif e.get("recurrence"):
            masters[str(e["id"])] = e
        else:
            singles.append(e)
    out: list[Src] = []

    def add(e: dict, s, f, inst: str, owner: dict | None = None) -> None:
        if not _overlaps(s, f, start, end, local):
            return
        whose = owner or e
        if e.get("status") == "cancelled" or e.get("eventType", "default") not in google_cal.KEPT_TYPES:
            return
        uid = str(e.get("iCalUID") or whose.get("iCalUID") or "")
        if not uid:
            mark(str(e.get("id")), "no iCalUID")
            return
        people = [a for a in e.get("attendees") or [] if isinstance(a, dict)]
        title = " ".join(str(e.get("summary") or "").split())[:ical.MAX_SUMMARY] or "(no title)"
        if isinstance(s, datetime):
            s, f = s.astimezone(local), f.astimezone(local)
        out.append(Src(
            cal=PERSONAL, uid=uid, inst=inst, start=s, end=f, all_day=not isinstance(s, datetime),
            title=title, location=str(e.get("location") or "").strip(),
            transparent=e.get("transparency") == "transparent", cancelled=False,
            organizer=str((e.get("organizer") or {}).get("email", "")).lower(), partstat=_partstat(e),
            ours=_ours_google(e, whose), ext_id=str(e.get("id")), calendar_name=address,
            attendees=tuple(str(a.get("email", "")).lower() for a in people), **_private(e, whose),
            kind=_said_kind(e, whose)))

    def one(e: dict, inst: str, owner: dict | None = None) -> None:
        try:
            s, f = _when(e["start"], local), _when(e["end"], local)
            if isinstance(s, datetime) != isinstance(f, datetime):
                raise ValueError("mixed times")
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            if e.get("status") != "cancelled":
                mark(str(e.get("id")), "its times: " + scrub(exc))
            return
        add(e, s, f, inst, owner)

    for e in singles:
        one(e, "")
    for mid, m in masters.items():
        changed = changes.pop(mid, {})
        if m.get("status") == "cancelled":
            continue                      # a series taken off takes its changed days with it
        try:
            starts, dur = _instances(m, start, end, local)
        except (KeyError, TypeError, ValueError, AttributeError, ical.Unreadable) as exc:
            mark(mid, "its repeats: " + scrub(exc))
            continue
        for s in starts:
            k = ical._key(s)
            if k not in changed:
                add(m, s, s + dur, k)
        for k, e in changed.items():
            one(e, k, m)
    for changed in changes.values():
        for k, e in changed.items():
            one(e, k)
    if unread and not quiet:
        log.warning("one sync: %d Gmail events couldn't be placed", len(unread))
    return _sorted(out, local)


def _sorted(out: list[Src], local: ZoneInfo) -> list[Src]:
    def at(v):
        return v if isinstance(v, datetime) else datetime.combine(v, time(0), tzinfo=local)
    return sorted(out, key=lambda x: (at(x.start).astimezone(timezone.utc), x.key))


# -- Family: iCloud --------------------------------------------------------------------------------

def _family_why(outcome) -> str:
    return {"no_credentials": "Family isn't set up",
            "auth": "iCloud refused the app-specific password",
            "mismatch": "the saved address isn't the Family calendar"}.get(outcome.kind, "Family couldn't be read")


def read_family(client, cursor: dict, *, full: bool = False) -> Read:
    """Family: nothing to read when its ctag hasn't moved; else what changed since the stored sync
    token, fetched whole; else (no token, `full`, or the token refused) every event, fetched whole.
    Resource ids are href paths (caldav.href_path)."""
    old = dict(cursor or {})
    outcome, ctag, token = client.sync_state()
    if outcome.kind != "ok":
        return _failed(FAMILY, full, old, _family_why(outcome))
    stored = str(old.get("token") or "")
    if not full and stored and ctag and ctag == old.get("ctag"):
        return Read(FAMILY, True, False, cursor=old, unchanged=True)
    rebuilt = False
    if not full and stored:
        outcome, changed, gone, new = client.sync_changes(stored)
        if outcome.kind == "ok":
            removed = {caldav.href_path(h) for h in gone}
            outcome, found, missing = client.multiget(sorted(changed)) if changed else (outcome, {}, set())
            if outcome.kind != "ok":
                return _failed(FAMILY, False, old, _family_why(outcome))
            removed |= missing
            upserts = {rid: v for rid, v in found.items() if rid not in removed}
            return Read(FAMILY, True, False, upserts, removed, {"token": new, "ctag": ctag},
                        unchanged=not upserts and not removed)
        if outcome.kind != "refused":
            return _failed(FAMILY, False, old, _family_why(outcome))
        rebuilt = True
    outcome, listed = client.list_all()
    if outcome.kind != "ok":
        return _failed(FAMILY, True, old, _family_why(outcome))
    outcome, found, _ = client.multiget(sorted(listed)) if listed else (outcome, {}, set())
    if outcome.kind != "ok":
        return _failed(FAMILY, True, old, _family_why(outcome))
    # One taken off between the list and the fetch is simply not there: a full read is the whole view.
    return Read(FAMILY, True, True, dict(found), set(), {"token": token, "ctag": ctag}, rebuilt=rebuilt)


def _ours_family(raw: str) -> set[str]:
    """The uids in this resource that nothing is derived from: a copy this App derived (its marker, which
    only the copies' builders in caldav.py write, or a uid of a copy's form), or one of its own test events."""
    _, events = ical.parse_calendar(raw)
    return {ev.uid for ev in events
            if ev.uid.startswith(OURS_UID_PREFIXES) or ev.first(caldav.MARKER) is not None
            or ev.first(TEST_MARK) is not None}


def expand_family(view: dict[str, str], start: datetime, end: datetime, tz: str,
                  *, unreadable: set[str] | None = None, reasons: dict[str, str] | None = None) -> list[Src]:
    """Every occurrence on Family in [start, end), each resource expanded by ical.window (its series,
    excluded dates and changed days; a cancelled one is no occurrence). Hrefs with an event that
    couldn't be placed are added to `unreadable`, when given, and its Unreadable reason to `reasons`
    (then the caller says so, once per change: nothing is logged here)."""
    local = ZoneInfo(tz)
    quiet = unreadable is not None
    unread = unreadable if unreadable is not None else set()
    why = reasons if reasons is not None else {}
    out: list[Src] = []
    for rid in sorted(view):
        raw = view[rid]
        try:
            w = ical.window(raw, start=start, end=end, tz=tz, fallback_name=caldav.CALENDAR_NAME)
            ours = _ours_family(raw)
        except (ical.Unreadable, ValueError, TypeError) as exc:
            unread.add(rid)
            why.setdefault(rid, scrub(exc) or type(exc).__name__)
            continue
        if w.unreadable:
            unread.add(rid)
            why.setdefault(rid, "; ".join(w.reasons) or "an event couldn't be placed")
        for o in w.occurrences:
            s, f = o.start, o.end
            if isinstance(s, datetime):
                s, f = s.astimezone(local), f.astimezone(local)
            out.append(Src(
                cal=FAMILY, uid=o.uid, inst=o.instance, start=s, end=f, all_day=o.all_day, title=o.summary,
                location=o.location, transparent=o.transparent, cancelled=False, organizer=o.organizer,
                partstat=o.partstat, ours=o.uid in ours or o.uid.startswith(OURS_UID_PREFIXES), ext_id=rid,
                calendar_name=o.calendar, attendees=o.attendees, private=o.private))
    if unread and not quiet:
        log.warning("one sync: %d Family events couldn't be placed", len(unread))
    return _sorted(out, local)


_UID_LINE = re.compile(r"^UID(?:;[^:\r\n]*)?:(.+?)\r?$", re.M)


def source_uids(cal: str, view: dict[str, str], rids) -> set[str]:
    """The uids (as sync_model.Src.uid has them) of the events held in these resources, for resources a
    read couldn't place: each block owned for one of them is kept as it is (0.28.1). See resolve_uids."""
    return resolve_uids(cal, view, rids)[0]


def resolve_uids(cal: str, view: dict[str, str], rids) -> tuple[set[str], set[str]]:
    """The uids of the events held in these unreadable resources, and the resources no uid could be found
    for. Personal: a Google id gives its iCalUID; a changed day without one gives its series' (through
    recurringEventId, when the series was read); a series gives its changed days' too. Family: the UID
    lines of the .ics, read as text, since the whole of it may not parse. A resource left unmapped can't
    be tied to its blocks, so the engine sends nothing on the other calendar while it lasts."""
    wanted = set(rids)
    out: set[str] = set()
    unmapped: set[str] = set()
    if cal == PERSONAL:
        days: dict[str, set[str]] = {}
        for raw in view.values():
            e = _json(raw)
            master, uid = str(e.get("recurringEventId") or ""), str(e.get("iCalUID") or "")
            if master and uid:
                days.setdefault(master, set()).add(uid)
        for rid in sorted(wanted):
            e = _json(view.get(rid) or "")
            got = set(days.get(rid, ()))
            uid = str(e.get("iCalUID") or "")
            if not uid and e.get("recurringEventId"):
                uid = str(_json(view.get(str(e["recurringEventId"])) or "").get("iCalUID") or "")
            if uid:
                got.add(uid)
            if got:
                out |= got
            else:
                unmapped.add(rid)
        return out, unmapped
    for rid in sorted(wanted):
        raw = view.get(rid) or ""
        text = re.sub(r"\r?\n[ \t]", "", raw)
        got = {m.group(1).strip() for m in _UID_LINE.finditer(text) if m.group(1).strip()}
        if got:
            out |= got
        else:
            unmapped.add(rid)
    return out, unmapped

"""The one sync's writing (ONESYNC.md "Writing"): what to change on one calendar, and changing it.

reconcile() is pure: the wants for one calendar against the blocks the sync owns there and what a
read found for them gives the ops, sorted, the same every time.

A writer applies one op through the journal, never around it:
  1. the journal row (planned, with the exact id and gen) is committed;
  2. it is marked sent only while the fence is still the cycle's, in that same transaction (a mode
     change in between means nothing goes out);
  3. the request, guarded: a create can't land twice (Google: a fixed id; CalDAV: If-None-Match),
     an update or a delete only over the version read (If-Match);
  4. confirmed (2xx), then read back by that exact id or href and compared with what was sent.
A request whose answer was lost, and a row a restart finds planned, sent or confirmed (landed, not yet
read back), are settled by reading that exact id before anything for the block is tried again
(recover). Nothing here retries blind.

Only TransportError is caught (inside the clients), as everywhere: the stop signal must get through.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass, replace
from datetime import date, datetime, timezone
from typing import Callable
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from . import caldav, family_copy, google_cal, ical, sync_plan
from .ledger import iso
from .sync_model import FAMILY, PERSONAL, Want
from .sync_store import (CONFIRMED, CREATE, DELETE, FAILED, LIVE, READBACK, UNKNOWN, UPDATE, JournalRow,
                         OwnedRow, SyncStore, owned_dict, when_of, when_text)

RECREATE = "recreate"          # a Family copy he deleted by hand: made again
EXCEPTION = "exception"        # a Personal block he deleted by hand: recorded, never made again
OPS = (CREATE, RECREATE, UPDATE, DELETE, EXCEPTION)
MARK = "onesync"               # Google: extendedProperties.private harness=onesync
GEN_STEPS = 3                  # new ids tried for one create before it fails

# What apply() and recover() say back.
CONFLICT = "conflict"          # the block changed since it was read (412): the engine replans
FENCED = "fenced"              # the mode changed under the cycle: nothing was sent
RECORDED = "recorded"          # an exception recorded; nothing was sent


def google_id(key: str, gen: int) -> str:
    return "hs" + hashlib.sha256(f"onesync:{key}:{gen}".encode()).hexdigest()[:32]


def caldav_uid(key: str) -> str:
    return "hs-" + hashlib.sha256(f"onesync:{key}".encode()).hexdigest()[:32]


def _norm(v: datetime | date) -> str:
    """A time by the moment it names, whatever offset it was written or read in."""
    if isinstance(v, datetime):
        return v.astimezone(timezone.utc).isoformat()
    return v.isoformat()


def place(text) -> str:
    """A block's place as hashed, journaled and read back: its words, with any run of spacing one space."""
    return " ".join(str(text or "").split())


def hash_of(title: str, start: datetime | date, end: datetime | date, all_day: bool,
            location: str = "", private: bool = True, free: bool | None = None) -> str:
    """What a block says, as written_hash keeps it: its title and times, and its place, privacy and
    shown-as when they aren't how every block looked before those were kept (no place, private, free only
    by its title). So a hash written then still holds, and nothing is written again to add them."""
    text = f"{title}\n{_norm(start)}\n{_norm(end)}\n{int(bool(all_day))}"
    plain = google_cal.shown_free(title)
    look = (place(location), bool(private), plain if free is None else bool(free))
    if look != ("", True, plain):
        text += f"\n{look[0]}\n{int(look[1])}{int(look[2])}"
    return hashlib.sha256(text.encode()).hexdigest()[:32]


def want_hash(w: Want) -> str:
    return hash_of(w.title, w.start, w.end, w.all_day, w.location, w.private, w.free)


@dataclass(frozen=True)
class Block:
    """One of our blocks as a read found it now."""
    title: str
    start: datetime | date
    end: datetime | date
    all_day: bool
    etag: str = ""
    cancelled: bool = False
    location: str = ""
    private: bool = True
    free: bool | None = None        # None: as its title says
    wrote: str = ""                 # just written, not read since: the hash it was written with
    theirs: bool = False            # a Family copy made into an event of their own (caldav_block): never touched

    def content_hash(self) -> str:
        return self.wrote or hash_of(self.title, self.start, self.end, self.all_day, self.location,
                                     self.private, self.free)

    def words_hash(self) -> str:
        """Its title and times alone, as a hash was before the rest was kept."""
        return hash_of(self.title, self.start, self.end, self.all_day)

    def look(self, free: bool | None = None) -> tuple[str, bool, bool]:
        """(place, private, shown free), as _look reads a journal row's. One read back with no shown-as of its
        own (a Family copy) takes `free`, the want's own, when given: its words never say busy or free."""
        free = self.free if self.free is not None else free
        return place(self.location), bool(self.private), \
            google_cal.shown_free(self.title) if free is None else bool(free)

    def says(self, written: str) -> bool:
        """Still what was written. One written without a place, a privacy or a shown-as of its own is
        judged by its title and times, as it always was: a place he put on it by hand is his. One read back
        with no shown-as of its own says either one, so a want's explicit busy or free is never rewritten."""
        frees = (False, True) if self.free is None else ()
        return written in (self.content_hash(), self.words_hash(), *(
            hash_of(self.title, self.start, self.end, self.all_day, self.location, self.private, f) for f in frees))


@dataclass(frozen=True)
class Op:
    kind: str                       # create | recreate | update | delete | exception
    cal: str
    key: str
    want: Want | None = None
    row: OwnedRow | None = None
    etag: str = ""                  # an update's or a delete's guard: the version read, else the one written
    marked: bool = False            # a private mark on the block is his: an update leaves it as it is


@dataclass(frozen=True)
class Result:
    state: str                      # readback | conflict | failed | unknown | fenced | recorded
    why: str = ""                   # plain words, no ids
    journal: int | None = None
    ext_id: str = ""


# -- reconcile: pure -------------------------------------------------------------------------

def _found(actual: dict[str, Block], row: OwnedRow) -> Block | None:
    for k in (row.ext_id, row.href, caldav.href_path(row.href) if row.href else ""):
        if k and k in actual:
            return actual[k]
    return None


def _his_look(row: OwnedRow, block: Block) -> bool:
    """An old-worded one he has set a place, a privacy or a shown-as on by hand. (One of the old copiers', "hb",
    may hold a place they wrote: that alone isn't his.)"""
    seen = replace(block, location="") if row.ext_id.startswith("hb") else block
    return seen.content_hash() != row.written_hash == block.words_hash()


def looks_only(row: OwnedRow, want: Want) -> bool:
    """The same times: only what it's called, or how it looks, is to change."""
    return (_norm(row.start), _norm(row.end)) == (_norm(want.start), _norm(want.end))


def hides(op: Op) -> bool:
    """It takes a name off a block on Gmail (its event was made private, or its name now tells a secret), or takes
    it off again where that didn't land."""
    return op.kind == UPDATE and op.cal == PERSONAL and op.row is not None and op.want.private and (
        op.row.title != op.want.title or looks_only(op.row, op.want))


def paced(ops: list[Op], limit: int) -> list[Op]:
    """The ops with the changes of name or look alone held to `limit`, soonest first; the rest come in the next
    cycles. A change of time never waits, nor does one that hides a name: those go before everything else."""
    later = sorted((o for o in ops if o.kind == UPDATE and o.row is not None and not o.want.private
                    and looks_only(o.row, o.want)), key=lambda o: (_norm(o.want.start), o.key))
    held = {o.key for o in later[limit:]}
    return sorted((o for o in ops if o.key not in held), key=lambda o: not hides(o))


def _fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text) if unicodedata.category(c) != "Mn").casefold()


def merged(ours: str, wrote: str, theirs: str) -> str:
    """_merged, and when the change hides a trip's place, no word of that place in it, however it was typed: each goes
    where it stands whole. If part of one may be left, or is in another word, what is whose can't be told: ours alone."""
    place, away = family_copy.place_of(wrote), family_copy.AWAY
    if family_copy.place_of(ours) != away or place in ("", away):
        return _merged(ours, wrote, theirs)
    words = re.findall(r"\w+", place)
    if not words:
        return ours
    first = iter([] if re.search(rf"\b{away}\b", theirs, re.I) else [away])
    theirs = re.sub(r"(?<!\w)" + r"\W+".join(map(re.escape, words)) + r"(?!\w)", lambda _: next(first, ""), theirs,
                    flags=re.I)
    left, own, words = _fold(theirs), re.findall(r"\w+", _fold(ours)), [_fold(w) for w in words]
    if "".join(words) in left or any(
            w not in own and (w in left if len(w) > 3 else re.search(rf"\b{w}\b", left)) for w in words):
        return ours
    return " ".join(_merged(ours, wrote.replace(f" - {place}", f" - {away}", 1), theirs).split())


def _merged(ours: str, wrote: str, theirs: str) -> str:
    """What a Family copy is called when both sides may have changed it: `wrote` is what this last called it, `ours`
    what it is called now, `theirs` what the calendar shows. This's own words follow the event; the words a family
    member typed stay (ONESYNC.md, "Family copies")."""
    def at(words: str) -> re.Pattern:       # whole words: "Sam - Dentist" isn't in "Sam - Dentistry"
        return re.compile(rf"(?<!\w){re.escape(words)}(?!\w)")
    if not theirs.strip():
        return ours
    if not wrote.strip():
        return theirs                       # no telling which words were this's
    if at(wrote).search(theirs):
        if wrote in ours and at(ours).search(theirs):
            return theirs                   # it says ours already
        return at(wrote).sub(lambda _: ours, theirs, count=1)
    # Reworded by hand: only the words of ours that changed, if they are still there, once.
    old, new = wrote.split(), ours.split()
    while old and new and old[0] == new[0]:
        del old[0], new[0]
    while old and new and old[-1] == new[-1]:
        del old[-1], new[-1]
    gone = at(" ".join(old))
    return gone.sub(lambda _: " ".join(new), theirs) if old and new and len(gone.findall(theirs)) == 1 else theirs


def strays(row: OwnedRow, want: Want, block: Block) -> bool:
    """A Family copy that isn't as it should be. Its times are the event's alone; its name, only while blank or when
    the event's own words changed: words typed on it are no difference."""
    return row.written_hash != want_hash(want) or not block.title.strip() or \
        (_norm(block.start), _norm(block.end)) != (_norm(want.start), _norm(want.end))


def _differs(row: OwnedRow, want: Want, block: Block | None) -> bool:
    if want.cal == FAMILY and block is not None:
        return strays(row, want, block)
    if row.written_hash != want_hash(want):         # the want moved on
        return block is None or not (looks_only(row, want) and _his_look(row, block))
    return block is not None and not block.says(row.written_hash)    # a hand edit


def _marked(want: Want, row: OwnedRow, block: Block | None) -> bool:
    """A block named before, by the record and the last read, and named still: a private mark on it is his own (one this
    makes private has the old words)."""
    old = sync_plan.PLAIN_TITLES.values()
    return want.cal == PERSONAL and not want.private and not {row.title, block.title if block else ""} & set(old)


def reconcile(cal: str, wants: dict[str, Want], owned: dict[str, OwnedRow], actual: dict[str, Block],
              proof: Callable[[OwnedRow], bool], held: Callable[[str], bool] | None = None) -> list[Op]:
    """The ops that bring `cal` to its wants. `actual`: what a read found for our ids (ext_id or href
    -> Block); one not in it wasn't found. `proof(row)`: an owned block with no want may go (its
    source proven gone, or a rule reason). Personal blocks he deleted by hand (a cancelled read of
    our id) give an exception, never a write; Family copies he deleted are made again, and one a family
    member made their own is left. `held(source)`: a source a read couldn't place; every block for it is left exactly as
    it is (no op at all)."""
    ops: list[Op] = []
    for key in sorted(set(wants) | set(owned)):
        want, row = wants.get(key), owned.get(key)
        if want is not None and want.cal != cal:
            want = None
        if row is not None and row.cal != cal:
            row = None
        if held is not None and any(x is not None and x.source and held(x.source) for x in (want, row)):
            continue
        if row is None or not row.live:
            if want is not None:
                ops.append(Op(CREATE, cal, key, want, row))
            continue
        block = _found(actual, row)
        if block is not None and block.theirs:
            continue
        guard = block.etag if block is not None and block.etag else row.etag
        if cal == PERSONAL and block is not None and block.cancelled:
            ops.append(Op(EXCEPTION, cal, key, want, row))
            continue
        if cal == FAMILY and (block is None or block.cancelled):
            if want is not None:
                ops.append(Op(RECREATE, cal, key, want, row) if block is None
                           else Op(UPDATE, cal, key, want, row, guard))
            elif proof(row):
                ops.append(Op(DELETE, cal, key, None, row, guard))
            continue
        if want is None:
            if proof(row):
                ops.append(Op(DELETE, cal, key, None, row, guard))
            continue
        marked = _marked(want, row, block)
        if _differs(row, want, replace(block, private=False) if marked and block else block):
            ops.append(Op(UPDATE, cal, key, want, row, guard, marked))
    return ops


# -- writers ---------------------------------------------------------------------------------

def _after(w: Want) -> dict:
    return {"title": w.title, "start": when_text(w.start), "end": when_text(w.end), "all_day": bool(w.all_day),
            "role": w.role, "source": w.source, "day": w.day, "hash": want_hash(w),
            "location": place(w.location), "private": w.private, "free": w.free}


def look_of(w: Want) -> tuple[str, bool, bool]:
    return _look(_after(w))


def _look(after: dict) -> tuple[str, bool, bool]:
    """(place, private, shown free) of a journal row's block; one from before they were kept, or with no shown-as
    of its own (free None): as its title says."""
    free = after.get("free")
    free = google_cal.shown_free(after.get("title", "")) if free is None else bool(free)
    return place(after.get("location")), bool(after.get("private", True)), free


def _same(after: dict, block: Block) -> bool:
    try:
        s, e = when_of(after["start"]), when_of(after["end"])
    except (KeyError, ValueError):
        return False
    after = {**after, "title": after.get("shown", after.get("title"))}      # with a family member's words (merged)
    if after.get("marked"):
        block = replace(block, private=False)
    return (block.title == after.get("title") and type(s) is type(block.start) and type(e) is type(block.end)
            and s == block.start and e == block.end and _look(after) == block.look(after.get("free")))


class _Writer:
    cal = ""

    def __init__(self, store: SyncStore):
        self.store = store

    # what each calendar does
    def _read(self, j: JournalRow) -> tuple[str, str]:
        """The block at j's exact id: ("match" | "differs" | "gone" | "foreign" | "unknown", etag)."""
        raise NotImplementedError

    def _create(self, op: Op, fence: int) -> Result:
        raise NotImplementedError

    def _update(self, op: Op, fence: int) -> Result:
        raise NotImplementedError

    def _delete(self, op: Op, fence: int) -> Result:
        raise NotImplementedError

    def _href(self, ext_id: str) -> str:
        return ""

    # the protocol
    def apply(self, op: Op, fence: int) -> Result:
        if op.cal != self.cal or op.kind not in OPS:
            return Result(FAILED, "that change isn't for this calendar")
        if op.kind == EXCEPTION:
            return self._exception(op)
        if any(j.key == op.key for j in self.store.unresolved(self.cal)):
            self.recover(key=op.key)
            if any(j.key == op.key for j in self.store.unresolved(self.cal)):
                return Result(UNKNOWN, "an earlier write to this block isn't settled yet")
        if op.kind in (CREATE, RECREATE):
            return self._create(op, fence)
        if op.row is None:
            return Result(FAILED, "there is no record of this block")
        if not op.etag:
            return Result(FAILED, "there is no version to guard the change with")
        return self._update(op, fence) if op.kind == UPDATE else self._delete(op, fence)

    def recover(self, key: str | None = None) -> list[Result]:
        """Each planned, sent, unknown or confirmed row of this calendar settled by reading its exact id.
        A confirmed one landed (its 2xx came) and only its read back is owed: it is read, never sent again."""
        out = []
        self.store.waits.prune(self.store.ledger.now())
        for j in self.store.unresolved(self.cal):
            if (key is None or j.key == key) and self.store.waits.due(j.id, self.store.ledger.now()):
                got = self._settle(j, landed=j.state == CONFIRMED)
                if got.state == UNKNOWN:
                    self.store.waits.failed(j.id, self.store.ledger.now())
                else:
                    self.store.waits.over(j.id)
                out.append(got)
        return out

    def _exception(self, op: Op) -> Result:
        row = op.row
        if row is None:
            return Result(FAILED, "there is no record of this block")
        with self.store.ledger.tx() as db:
            self.store.add_exception(row.role, row.day, row.source, "deleted by hand", db=db)
            self.store.mark_gone(row.key, db=db)
        return Result(RECORDED, "", None, row.ext_id)

    def _start(self, key: str, op: str, ext_id: str, gen: int, before: dict | None, after: dict | None,
               fence: int) -> tuple[int, Result | None]:
        jid = self.store.plan(key, self.cal, op, ext_id, gen, before, after, fence)
        if not self.store.mark_sent(jid, fence):
            why = "the sync changed mode, so nothing was sent"
            self.store.mark(jid, FAILED, why)
            return jid, Result(FENCED, why, jid, ext_id)
        return jid, None

    def _fail(self, jid: int, ext_id: str, why: str, state: str = FAILED) -> Result:
        self.store.mark(jid, FAILED, why)
        return Result(state, why, jid, ext_id)

    def _keep(self, j: JournalRow, etag: str) -> None:
        a = j.after or {}
        self.store.upsert_owned(OwnedRow(
            key=j.key, cal=self.cal, ext_id=j.ext_id, href=self._href(j.ext_id), etag=etag, gen=j.gen,
            role=a.get("role", ""), title=a.get("title", ""), start=when_of(a["start"]), end=when_of(a["end"]),
            all_day=bool(a.get("all_day")), source=a.get("source", ""), day=a.get("day", ""), state=LIVE,
            written_at=iso(self.store.ledger.now()), written_hash=a.get("hash", "")))

    def _settle(self, j: JournalRow, landed: bool) -> Result:
        """After a 2xx (landed) or with no answer to go on: read the exact id and say what happened."""
        if landed:
            self.store.mark(j.id, CONFIRMED)
        how, etag = self._read(j)
        if how == "unknown":
            why = "written, not read back yet" if landed else "no answer, and it couldn't be read yet"
            self.store.mark(j.id, UNKNOWN, why)
            return Result(UNKNOWN, why, j.id, j.ext_id)
        if j.op == DELETE:
            if how == "gone":
                self.store.mark(j.id, READBACK)
                self.store.mark_gone(j.key)
                return Result(READBACK, "", j.id, j.ext_id)
            return self._fail(j.id, j.ext_id, "it is still there" if landed else "the removal didn't land")
        if how == "match":
            self.store.mark(j.id, READBACK)
            self._keep(j, etag)
            return Result(READBACK, "", j.id, j.ext_id)
        if how == "differs":
            # Ours, at our id, saying something else: kept as ours, so the next cycle puts it right.
            self._keep(j, etag)
            return self._fail(j.id, j.ext_id, "it reads back different from what was sent")
        if how == "gone":
            return self._fail(j.id, j.ext_id, "it isn't there on read back" if landed else "the write didn't land")
        return self._fail(j.id, j.ext_id, "that id holds an event that isn't ours")


def _google_why(out: google_cal.Outcome) -> str:
    return out.why or {"auth": "Google refused the key", "no_key": "no Google key is set",
            "denied": "Google says the calendar isn't shared with Harness",
            "unknown": "Google didn't answer", "gone": "it was already removed"}.get(
        out.kind, "Google refused the change")


def _private(ev: dict) -> dict:
    return (ev.get("extendedProperties") or {}).get("private") or {}


def google_block(ev: dict) -> Block | None:
    """One of our events as Google gives it, for reconcile's `actual`. None when it can't be read."""
    try:
        start, end = google_cal._when(ev["start"]), google_cal._when(ev["end"])
    except (KeyError, TypeError, ValueError):
        return Block("", date.min, date.min, True, str(ev.get("etag") or ""), True) \
            if ev.get("status") == "cancelled" else None
    return Block(str(ev.get("summary") or ""), start, end, not isinstance(start, datetime),
                 str(ev.get("etag") or ""), ev.get("status") == "cancelled",
                 place(ev.get("location")),
                 ev.get("visibility") in ("private", "confidential"), ev.get("transparency") == "transparent")


class GoogleWriter(_Writer):
    """Personal blocks: timed events in his calendar's zone, no note, marked as the sync's."""
    cal = PERSONAL

    def __init__(self, client: google_cal.GoogleCalendar, address: str, store: SyncStore, tz: str = ""):
        super().__init__(store)
        self.client = client
        self.address = address
        try:
            self.zone = ZoneInfo(tz) if tz else None
        except (ZoneInfoNotFoundError, ValueError):
            self.zone = None

    def _span(self, v: datetime | date) -> dict:
        if not isinstance(v, datetime):
            return {"date": v.isoformat()}
        zone = self.zone or v.tzinfo
        local = v.astimezone(zone) if self.zone else v
        out = {"dateTime": local.isoformat()}
        if getattr(zone, "key", None):
            out["timeZone"] = zone.key
        return out

    def _says(self, key: str, after: dict) -> dict:
        """What the sync says of a block, and all an update sends: his note, colour or alert on it stays."""
        location, private, free = _look(after)
        return {"summary": after["title"], "location": location,
                "start": self._span(when_of(after["start"])), "end": self._span(when_of(after["end"])),
                "visibility": "private" if private else "default",
                "transparency": "transparent" if free else "opaque",
                "extendedProperties": {"private": {"harness": MARK, "sync_key": key}}}

    def _body(self, ext_id: str, key: str, after: dict) -> dict:
        return {"id": ext_id, "status": "confirmed", **self._says(key, after),
                "reminders": {"useDefault": False},
                "guestsCanInviteOthers": False, "guestsCanSeeOtherGuests": False}

    def _changes(self, key: str, after: dict) -> dict:
        """_says as a PATCH: a time and a date can't both stand, so the other one is cleared."""
        says = self._says(key, after)
        if after.get("marked"):
            del says["visibility"]
        unset = {"date": None, "dateTime": None, "timeZone": None}
        return {**says, "start": {**unset, **says["start"]}, "end": {**unset, **says["end"]}}

    @staticmethod
    def _mine(ev: dict, key: str) -> bool:
        p = _private(ev)
        return p.get("harness") == MARK and p.get("sync_key") == key

    def _read(self, j: JournalRow) -> tuple[str, str]:
        how, ev = self.client.look(self.address, j.ext_id)
        if how == "gone":
            return "gone", ""
        if how != "ok" or ev is None:
            return "unknown", ""
        etag = str(ev.get("etag") or "")
        if ev.get("status") == "cancelled":
            return "gone", etag
        if not self._mine(ev, j.key):
            return "foreign", etag
        block = google_block(ev)
        if j.after and block is not None and _same(j.after, block):
            return "match", etag
        return "differs", etag

    def _create(self, op: Op, fence: int) -> Result:
        after = _after(op.want)
        before = owned_dict(op.row) if op.row else None
        gen = op.row.gen if op.row else 0
        last = Result(FAILED, "no id could be used")
        for _ in range(GEN_STEPS):
            ext = google_id(op.key, gen)
            jid, stop = self._start(op.key, CREATE, ext, gen, before, after, fence)
            if stop:
                return stop
            body = self._body(ext, op.key, after)
            out = self.client.insert(self.address, body)
            if out.kind == "ok":
                return self._settle(self.store.journal(jid), landed=True)
            if out.kind == "unknown":
                return self._settle(self.store.journal(jid), landed=False)
            if out.kind != "exists":
                return self._fail(jid, ext, _google_why(out))
            # 409: the id is taken. Ours and deleted: brought back. Ours and there: an earlier try landed.
            how, ev = self.client.look(self.address, ext)
            if how == "unknown" or (how == "ok" and ev is None):
                why = "that id is taken, and it couldn't be read"
                self.store.mark(jid, UNKNOWN, why)
                return Result(UNKNOWN, why, jid, ext)
            ev = ev or {}
            private = _private(ev)
            ours = not private or self._mine(ev, op.key)        # a deleted one may keep only its id
            if how == "ok" and ev.get("status") == "cancelled" and ours and ev.get("etag"):
                out = self.client._ask(self.address, "PUT", ext, body, str(ev["etag"]))
                if out.kind == "ok":
                    return self._settle(self.store.journal(jid), landed=True)
                if out.kind == "unknown":
                    return self._settle(self.store.journal(jid), landed=False)
                if out.kind == "changed":
                    return self._fail(jid, ext, "it changed while it was being brought back", CONFLICT)
                return self._fail(jid, ext, _google_why(out))
            if how == "ok" and ev.get("status") != "cancelled" and self._mine(ev, op.key):
                return self._settle(self.store.journal(jid), landed=False)
            self.store.mark(jid, FAILED, "that id can't be used, so a new one is tried")
            gen += 1
            last = Result(FAILED, "no id could be used", jid, ext)
        return last

    def _update(self, op: Op, fence: int) -> Result:
        row = op.row
        after = {**_after(op.want), **({"marked": True} if op.marked else {})}
        jid, stop = self._start(op.key, UPDATE, row.ext_id, row.gen, owned_dict(row), after, fence)
        if stop:
            return stop
        out = self.client.change(self.address, row.ext_id, self._changes(op.key, after), op.etag)
        if out.kind == "ok":
            return self._settle(self.store.journal(jid), landed=True)
        if out.kind == "unknown":
            return self._settle(self.store.journal(jid), landed=False)
        if out.kind == "changed":
            return self._fail(jid, row.ext_id, "it changed since it was read", CONFLICT)
        return self._fail(jid, row.ext_id, _google_why(out))

    def _delete(self, op: Op, fence: int) -> Result:
        row = op.row
        jid, stop = self._start(op.key, DELETE, row.ext_id, row.gen, owned_dict(row), None, fence)
        if stop:
            return stop
        out = self.client.drop(self.address, row.ext_id, op.etag)
        if out.kind in ("ok", "gone") or out.status == 404:
            return self._settle(self.store.journal(jid), landed=True)
        if out.kind == "unknown":
            return self._settle(self.store.journal(jid), landed=False)
        if out.kind == "changed":
            return self._fail(jid, row.ext_id, "it changed since it was read", CONFLICT)
        return self._fail(jid, row.ext_id, _google_why(out))


def _caldav_why(out: caldav.Outcome) -> str:
    return {"auth": "iCloud refused the app-specific password", "no_credentials": "iCloud isn't set up",
            "mismatch": "the saved address isn't the Family calendar", "unknown": "iCloud didn't answer",
            "gone": "it was already removed"}.get(out.kind, "iCloud refused the change")


def caldav_block(ics: str, etag: str = "") -> Block | None:
    """Our event in a resource, for reconcile's `actual`. None when it can't be read. One that now repeats, has people
    invited or has a day of its own is `theirs`: writing or removing it could change days this knows nothing of, or
    send mail to the people on it."""
    try:
        _, events = ical.parse_calendar(ics)
        ev = events[0]
        start = ical.parse_when(ev.first("DTSTART"), timezone.utc)
        end = ical.parse_when(ev.first("DTEND"), timezone.utc) if ev.first("DTEND") else \
            start + ical.parse_duration(ev.first("DURATION").value)
    except (ical.Unreadable, AttributeError, IndexError, TypeError, ValueError):
        return None
    summary = ev.first("SUMMARY")
    status = ev.first("STATUS")
    return Block(ical.unescape(summary.value) if summary else "", start, end, not isinstance(start, datetime), etag,
                 bool(status and status.value.strip().upper() == "CANCELLED"), theirs=not caldav._is_plain(ics))


class CalDavWriter(_Writer):
    """Family copies: made in build_copy_ics's shape (times only), at a fixed href per key, and changed where they are,
    so what a family member added stays (ONESYNC.md, "Family copies")."""
    cal = FAMILY

    def __init__(self, client: caldav.FamilyCalDav, store: SyncStore):
        super().__init__(store)
        self.client = client

    def _href(self, ext_id: str) -> str:
        return ext_id

    def _read(self, j: JournalRow) -> tuple[str, str]:
        out, body = self.client.fetch(j.ext_id)
        if out.kind == "gone":
            return "gone", ""
        if out.kind != "ok":
            return "unknown", ""
        etag = out.etag or ""
        try:
            _, events = ical.parse_calendar(body)
        except (ical.Unreadable, ValueError):
            return "foreign", etag
        uid = (j.after or {}).get("uid") or caldav_uid(j.key)
        if not events or any(e.uid != uid for e in events) or events[0].first(caldav.MARKER) is None:
            return "foreign", etag
        block = caldav_block(body, etag)
        if block is None or block.theirs:
            return "differs", etag
        if block.cancelled:
            return "gone", etag
        if j.after and _same(j.after, block):
            return "match", etag
        return "differs", etag

    def _create(self, op: Op, fence: int) -> Result:
        after = _after(op.want)
        href = self.client.href_for(caldav_uid(op.key))
        before = owned_dict(op.row) if op.row else None
        jid, stop = self._start(op.key, CREATE, href, 0, before, after, fence)
        if stop:
            return stop
        out = self.client.put_new(href, caldav.build_sync_ics(caldav_uid(op.key), op.key, op.want.title, op.want.start,
                                                              op.want.end, self.store.ledger.now()))
        if out.kind == "ok":
            return self._settle(self.store.journal(jid), landed=True)
        if out.kind in ("unknown", "changed"):
            # No answer, or something already at our href (an earlier try that landed, or ours put back):
            # read it to know which.
            return self._settle(self.store.journal(jid), landed=False)
        return self._fail(jid, href, _caldav_why(out))

    def _update(self, op: Op, fence: int) -> Result:
        """Read now and written over that version alone, so a word typed since the last read is kept too."""
        row, w = op.row, op.want
        out, body = self.client.fetch(row.ext_id)
        if out.kind != "ok":
            why = "it couldn't be read before the change" if out.kind == "failed" else _caldav_why(out)
            return Result(FAILED, why, None, row.ext_id)
        block = caldav_block(body, out.etag or "")
        if block is None or block.theirs:
            return Result(CONFLICT, "it changed since it was read", None, row.ext_id)
        after = _after(w)
        shown = merged(w.title, row.title, block.title)
        if shown != w.title:
            after["shown"] = shown
        uid = ical.parse_calendar(body)[1][0].uid
        if uid != caldav_uid(op.key):
            after["uid"] = uid              # an adopted copy: its uid stays at its href
        ics = caldav.edit_sync_ics(body, op.key, shown, w.start, w.end, self.store.ledger.now())
        jid, stop = self._start(op.key, UPDATE, row.ext_id, row.gen, owned_dict(row), after, fence)
        if stop:
            return stop
        out = self.client.replace(row.ext_id, block.etag or op.etag, ics)
        if out.kind == "ok":
            return self._settle(self.store.journal(jid), landed=True)
        if out.kind == "unknown":
            return self._settle(self.store.journal(jid), landed=False)
        if out.kind == "changed":
            return self._fail(jid, row.ext_id, "it changed since it was read", CONFLICT)
        return self._fail(jid, row.ext_id, _caldav_why(out))

    def _delete(self, op: Op, fence: int) -> Result:
        row = op.row
        jid, stop = self._start(op.key, DELETE, row.ext_id, row.gen, owned_dict(row), None, fence)
        if stop:
            return stop
        out = self.client.remove_at(row.ext_id, op.etag)
        if out.kind in ("ok", "gone"):
            return self._settle(self.store.journal(jid), landed=True)
        if out.kind == "unknown":
            return self._settle(self.store.journal(jid), landed=False)
        if out.kind == "changed":
            return self._fail(jid, row.ext_id, "it changed since it was read", CONFLICT)
        return self._fail(jid, row.ext_id, _caldav_why(out))

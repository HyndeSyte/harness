"""His answer to an invitation, tapped on his site: Yes, Maybe or No.

The tap is one of site_taps.py, of the kind "invitation": what it is on, the answer, and that it is his are checked there.
Its id says which event of his page it is, and whether it answers this one or every one (`tap_id`).

This App sets the answer itself, once a live test showed that Google lets it and that whoever invited him is told
(`allowed`); until then his site has no buttons. So that nobody ever gets two mails for one tap:

- a tap's place as the one answer out for that event is claimed in the write that keeps the tap, before Google is asked
  anything; an answer is never written a second time, whatever Google said;
- while an answer to an event or its series may still go out, no other tap for it is taken;
- it "went" only once the event itself is read back with the answer he tapped on it; when it can't be seen there, it
  isn't confirmed ("unsure").

Logs hold no title and no name: whoever invites him writes those.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from datetime import datetime, timedelta
from typing import Callable

from . import ical, site_guard
from .commands import is_paused
from .discord_api import escape
from .google_cal import _when
from .site_days import PLACE_MAX, TITLE_MAX, _line, _name, _span        # an event is called here what his page calls it
from .site_taps import Offer, Tap, Word, digest
from .sync_model import PERSONAL, Src

log = logging.getLogger("harness.invites")

OPTION, PROOF = "invitations", "invite_alone"
WAY = 1                                      # raise it with any change to what an answer asks of Google: a new live test then
A_DAY = 20                                   # answers sent in a day, at most
NOT_PEOPLE = (".gserviceaccount.com", "calendar.google.com")     # a program; a group's, a room's or a feed's calendar
SCOPES = {"one": "This one", "all": "Every one"}
ANSWERS = {"yes": "accepted", "maybe": "tentative", "no": "declined"}
SAID = {"ACCEPTED": "yes", "TENTATIVE": "maybe", "DECLINED": "no"}
SETTLE = timedelta(minutes=5)                # past this one that can't be seen on the event isn't confirmed
SOON = timedelta(minutes=2)                  # "sending" until then, "checking" after
LATE = timedelta(hours=1)                    # how long one not confirmed, or never read, is still read
KEEP = timedelta(days=1)                     # how long the page still shows how an answer went
EVERY = timedelta(seconds=15)                # how often an answer on its way is looked at
TRIES = 3                                    # when the event changed between the read and the write

# What came of a tap, with words for him (site_taps.py SETTLED).
GOING = Word("sending", "Your answer is on its way. Your calendar page shows when it has gone.")
ALREADY = Word("refused", "Your calendar already has that answer, so nothing was sent.")
BUSY = Word("refused", "That answer wasn't sent: another one to this invitation is still on its way. Once your calendar page "
                       "shows how that one went, you can answer again.")
OLDER = Word("refused", "That answer wasn't sent: you tapped another one after it.")
CHANGED = Word("refused", "That answer wasn't sent: the invitation isn't what your page showed any more. The page has it as "
                          "it is now in a few minutes.")
FULL = Word("refused", f"That answer wasn't sent: {A_DAY} went from your site in the last day, and Harness stops there.")
STOPPED = Word("refused", "That answer wasn't sent: calendar work is stopped.")
NOT_WRITTEN = Word("error", "That answer wasn't sent: your calendar couldn't be reached. You can answer again.")
NOT_KNOWN = Word("error", "Harness stopped while it sent that answer and can't say any more whether it went. Your calendar "
                          "shows your answer as it is now.")


def proven(google, address: str) -> str:
    """What a passed live test leaves in the ledger: a yes for this very key, his calendar and the way an answer is written,
    and for no other."""
    return "yes " + hashlib.sha256(json.dumps([WAY, (address or "").strip().lower(), google.key()]).encode()).hexdigest()[:24]


def allowed(data_dir: str, ledger, google, address: str) -> bool:
    """Whether his site may have the buttons: once the live test proved it, and not while the option says off."""
    try:
        with open(os.path.join(data_dir, "options.json"), encoding="utf-8") as f:
            return json.load(f).get(OPTION) != "off" and bool(address and google.key()) \
                and ledger.get_meta(PROOF) == proven(google, address)
    except Exception:                            # noqa: BLE001: what can't be read turns nothing on
        return False


def answer_body(e: dict, status: str) -> dict:
    """His own entry with the new answer, and no other guest: all that Google is asked to change."""
    me = next(a for a in e["attendees"] if a.get("self"))
    return {"attendees": [{**me, "responseStatus": status}], "attendeesOmitted": True}


def tap_id(k: str, scope: str) -> str:
    """The thing a tap is on: `k`, the event's in the days his page shows (site_days.py), and this one or every one."""
    return f"{k}-{scope}"


def strings(title: str, start: str, end: str, place: str, who: str, sender: str, series: str, scope: str, whole: bool) -> tuple[str, ...]:
    """What his tap signs of an invitation; surface/shared/invite.ts makes the same. All that his page shows, as the days
    say it, then two marks it doesn't show: the sender's address (`sender`) and, for every one, its days (`series`)."""
    return (title, start, end, place, who, *([SCOPES[scope]] if whole else []), "Answers: Yes / Maybe / No", sender,
            *([series] if scope == "all" else []))


def _status(event: dict) -> str:
    return next((str(a.get("responseStatus") or "") for a in event.get("attendees") or [] if a.get("self")), "")


def _mail(event: dict, who: str) -> str:
    return str((event.get(who) or {}).get("email") or "").strip().lower()


def _guest(event: dict, mine=frozenset()) -> bool:
    """An event another person invited him to: the only kind that is answered. Never one that this App's own Google
    account, or any other program's, put on his calendar: whoever has its key could make an invitation from anyone. Nor
    one from a calendar that is no person, from Gmail's own events, or made or sent by an address of his (`mine`)."""
    maker, host = _mail(event, "creator"), _mail(event, "organizer")
    return event.get("status") != "cancelled" and not (event.get("organizer") or {}).get("self") and bool(_status(event)) \
        and bool(maker and host) and not (maker.endswith(NOT_PEOPLE) or host.endswith(NOT_PEOPLE)) and not {maker, host} & mine \
        and event.get("eventType", "default") == "default" and not event.get("privateCopy")


def _who(event: dict) -> str:
    """Who invited him, by the name on it and never an address, or ""."""
    return _line(str((event.get("organizer") or {}).get("displayName") or ""), 80)


def _series(e: dict) -> list:
    """How a series repeats, however Google writes it: its lines, their parts and the lists in those in any order."""
    part = lambda p: [p.rpartition("=")[0], sorted(p.rpartition("=")[2].split(","))]                  # noqa: E731
    rule = sorted(sorted(map(part, re.split("[;:]", "".join(str(r).upper().split())))) for r in e.get("recurrence") or [])
    return [rule, *_span(_when(e["start"]), _when(e["end"])), *(str(e[x].get("timeZone") or "") for x in ("start", "end"))]


def _seen(e: dict) -> tuple[str, ...]:
    """What his page has of the event Google has now, as the sync (sync_read.py) and the days (site_days.py) make it."""
    title = " ".join(str(e.get("summary") or "").split())[:ical.MAX_SUMMARY]
    return (_line(title, TITLE_MAX) or "(no title)", *_span(_when(e["start"]), _when(e["end"])),
            _line(str(e.get("location") or "").strip(), PLACE_MAX), _who(e), _mail(e, "organizer"))


class Invites:
    """invite:<the event's or its series' id> in the ledger's meta is the last tap for it. Taps come in the controller's one
    thread (site_taps.Kind), `look` in the sync's: each write of a row is made only while the row is as it was read."""

    only_answers = True                          # it changes no event of his: any thumbs up for the device will do

    def __init__(self, sync, on: Callable[[], bool], mark: Callable[..., str]):
        self.sync, self.ledger, self.google = sync, sync.ledger, sync.google
        self.on, self.mark = on, mark
        self._looked: datetime | None = None
        self.me: Callable[[], set] = lambda: set()       # his other addresses; set by the caller

    def _marks(self, e: dict, every: bool) -> tuple[str, str]:
        """What a tap signs unseen: the sender's address and, for every one, how it repeats."""
        return self.mark("sender", _mail(e, "organizer")), self.mark("series", _series(e)) if every else ""

    def _mine(self) -> set:
        """Every address of his, the one of this calendar too."""
        return {a for a in (str(x or "").strip().lower().removeprefix("mailto:") for x in (self.sync.address_fn(), *self.me())) if a}

    # -- what his page is told -------------------------------------------------------------------
    def _rows(self) -> dict[str, dict]:
        return {r["key"][7:]: json.loads(r["value"]) for r in
                self.ledger.db.execute("SELECT key, value FROM meta WHERE key LIKE 'invite:%'")}

    def _row(self, base: str) -> dict | None:
        return json.loads(self.ledger.get_meta(f"invite:{base}") or "null")

    def _swap(self, base: str, was: dict | None, row: dict | None) -> bool:
        """`row` in place of `was`, only while `was` is what stands there (None: nothing)."""
        with self.ledger.tx() as db:
            if self._row(base) != was:
                return False
            if row is None:
                db.execute("DELETE FROM meta WHERE key=?", (f"invite:{base}",))
            else:
                self.ledger.set_meta(f"invite:{base}", json.dumps(row), db)
                self.ledger.event("invite", {"state": row["state"], "why": row.get("why", "")}, db=db)
        return True

    def _open(self, src: Src, raws: dict, mine: set) -> tuple[str, str, dict] | None:
        """For an event someone else invited him to: the id of the event or its series, this day's own id, and the
        raw event. None for any other."""
        if src.cal != PERSONAL or src.ours or src.cancelled or not src.partstat or src.ext_id not in raws:
            return None
        e = json.loads(raws[src.ext_id].raw)
        if not _guest(e, mine):
            return None
        if e.get("recurrence"):
            # A day nobody changed has no event of its own yet: Google names it by the series and its start. A series
            # cut off from an older one is named by both, its days by the older one alone.
            return e["id"], re.sub(r"_R\d{8}(T\d{6}Z?)?$", "", e["id"]) + "_" + src.inst, e
        return e.get("recurringEventId") or e["id"], e["id"], e

    def shown(self) -> Callable[[Src], dict | None]:
        """What the page is told of each event, read once for a whole message: `a` his answer now, `o` who invited him,
        `one` when only this day can be answered, `f` and `q` the marks that a tap on it signs (`strings`), and for his last
        tap `st` how it went, `why` when it didn't, `w` what he tapped."""
        if not self.on():
            return lambda src: None
        raws, rows, now, mine = self.sync.store.source(PERSONAL), self._rows(), self.ledger.now(), self._mine()

        def of(src: Src) -> dict | None:
            got = self._open(src, raws, mine)
            if got is None:
                return None
            base, _, e = got
            whole = bool(e.get("recurrence"))     # a day like the rest of its series, not one changed on its own
            out = {"a": SAID.get(src.partstat.upper(), "none"), **{k: v for k, v in zip("fq", self._marks(e, whole)) if v}}
            who = _who(e)
            if who:
                out["o"] = who
            if src.inst and not whole:
                out["one"] = True
            row = rows.get(base)
            if row and row["state"] != "gone" and (row["scope"] == "all" and whole or row["k"] == _name(src.key)):
                st = self._state(row, now)
                out.update(st=st, w=row["answer"], **({"why": row["why"]} if row.get("why") else {}))
            elif row and row["state"] == "out":
                out["st"] = "wait"               # another day of its series: no buttons until that one is settled
            return out
        return of

    @staticmethod
    def _state(row: dict, now: datetime) -> str:
        if row["state"] != "out":
            return row["state"]
        return "sending" if now - datetime.fromisoformat(row["at"]) < SOON else "checking"

    def stamp(self) -> str:
        """Changes whenever what the page is told of his taps does."""
        now = self.ledger.now()
        return f"{self.on()} " + " ".join(sorted(f"{b}={self._state(r, now)}{r['id']}" for b, r in self._rows().items()))

    # -- a tap -------------------------------------------------------------------------------------
    def _event(self, id: str) -> tuple | None:
        """The event an id is on: its or its series' id, this day's, the scope, and it as his page has it."""
        k, _, scope = id.rpartition("-")
        if scope not in SCOPES or not self.on():
            return None
        raws, mine = self.sync.store.source(PERSONAL), self._mine()
        for src in (self.sync.last_sources or self.sync.plan_now(self.ledger.now())[1]).values():
            got = self._open(src, raws, mine) if _name(src.key) == k else None
            if got is not None:
                return None if scope == "all" and not got[2].get("recurrence") else (*got[:2], scope, src, got[2])
        return None

    def find(self, id: str) -> Offer | None:
        got = self._event(id)
        if got is None:
            return None
        _, _, scope, src, e = got
        return Offer(strings(_line(src.title, TITLE_MAX) or "(no title)", *_span(src.start, src.end), _line(src.location, PLACE_MAX),
                             _who(e), *self._marks(e, scope == "all"), scope, bool(e.get("recurrence"))), frozenset(ANSWERS))

    def claim(self, tap: Tap, db) -> Word | str:
        got, now = self._event(tap.id), self.ledger.now()
        if got is None:
            return CHANGED
        base, day, scope, src, e = got
        was = self._row(base)
        sent = db.execute("SELECT count(*) FROM meta WHERE key>='site_tap:' AND key<'site_tap;' AND value>? AND value LIKE "
                          "'%\"kind\": \"invitation\"%' AND (value LIKE '%\"word\": \"sending\"%' OR value LIKE "
                          "'%\"word\": \"claimed\"%')", ((now - timedelta(days=1)).isoformat(),)).fetchone()[0]
        no = STOPPED if is_paused(self.ledger) else BUSY if was and was["state"] == "out" \
            else OLDER if was and tap.at < datetime.fromisoformat(was["tapped"]) else FULL if sent >= A_DAY else None
        if no is not None:
            return no
        self.ledger.set_meta(f"invite:{base}", json.dumps(
            {"id": tap.nonce, "k": _name(src.key), "scope": scope, "answer": tap.answer, "tapped": tap.at.isoformat(),
             "state": "out", "at": now.isoformat(), "event": base if scope == "all" else day, "base": base,
             "day": day, "whole": bool(e.get("recurrence")),
             "was": was and {k: v for k, v in was.items() if k != "was"}}), db)
        return (f"your {tap.answer.title()} to \"{escape(_line(src.title, 80) or '(no title)')}\""
                + (", every one," if scope == "all" else "")
                + " is on its way to whoever invited you. If that wasn't you, you can change the answer in your calendar.")

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        row = next((r for r in self._rows().values() if r["id"] == tap.nonce), None)
        if row is None:
            return NOT_WRITTEN
        paused = site_guard.over(self.ledger, tap.device, tap.label, tap.nonce)     # each answer can send a mail, so it counts as a change
        said, row = (Word("refused", paused), row) if paused else self._mark(tap.shown, row, stands)
        if said != GOING and row["state"] == "out":                      # nothing was written: as it was before this tap
            was = row["was"]
            self._swap(row["base"], row, None if said == ALREADY and was and was["state"] in ("failed", "unsure") else was)
        return said

    def found(self, tap: Tap) -> Word | None:
        row = next((r for r in self._rows().values() if r["id"] == tap.nonce), None)
        if row is None or row["state"] == "gone":
            return NOT_KNOWN
        if row.get("wrote") and row["state"] != "failed":
            return GOING                         # written or maybe written: `look` finds out how it went, and his page says it
        if row["state"] == "out" and not self._swap(row["base"], row, {**row, "state": "failed", "why": "calendar"}):
            return None                          # it changed this moment: looked at again
        return NOT_WRITTEN

    def _as_shown(self, row: dict, shown: str, day: dict, e: dict, mine: set) -> bool:
        """Whether both events, read just now, still are what he signed (`shown`): `day` the one his page had, `e` what the
        answer goes on, the same one or its series."""
        every = row["scope"] == "all"
        try:
            (title, _, _, *rest), (its, _, _, *others) = _seen(day), _seen(e)      # the times of a series are in its mark
            return _guest(day, mine) and _guest(e, mine) and bool(e.get("recurrence")) == every \
                and digest(strings(*_seen(day)[:-1], *self._marks(e, every), row["scope"], row["whole"])) == shown \
                and (title, rest) == (its, others) and (not every or day.get("recurringEventId") == row["base"])
        except (KeyError, TypeError, ValueError, AttributeError):
            return False                         # it can't be read, so nobody knows that it is
        except Exception as x:                   # noqa: BLE001: the same, but not one that Google's answer explains
            log.warning("an invitation couldn't be compared (%s)", type(x).__name__)
            return False

    def _mark(self, shown: str, row: dict, stands: Callable[[], str]) -> tuple[Word, dict]:
        """What came of the claimed tap, and its row as it stands then."""
        base = row["base"]
        try:
            address, mine = self.sync.address_fn() or "", self._mine()
        except Exception as e:                   # noqa: BLE001: nothing was written, so it is said at once
            log.warning("an answer to an invitation wasn't sent: his addresses couldn't be read (%s)", type(e).__name__)
            return NOT_WRITTEN, row
        for _ in range(TRIES):
            # What the answer goes on is read first, then the day his page showed. The write asks for the first one's very
            # version (its etag), so a change made at any moment since that read stops it, and all is read again.
            kind, e = self.google.look(address, base if row["scope"] == "all" else row["day"])
            kinds, day = {kind}, e
            if kind == "ok" and row["scope"] == "all":
                kind, day = self.google.look(address, row["day"])
                kinds.add(kind)
            if "unknown" in kinds:
                return NOT_WRITTEN, row
            if kinds != {"ok"} or not e.get("etag") or not self._as_shown(row, shown, day, e, mine):
                return CHANGED, row
            if _status(e) == ANSWERS[row["answer"]]:
                return ALREADY, row
            why = stands()
            if why:
                return Word("refused", f"That answer wasn't sent: {why}."), row
            out = {**row, "at": self.ledger.now().isoformat(), "event": e["id"], "wrote": True}
            if not self._swap(base, row, out):   # before the write, never after it, and only while the claim holds
                return NOT_WRITTEN, row
            row = out
            got = self.google.answer(address, e["id"], answer_body(e, ANSWERS[row["answer"]]), e.get("etag"))
            if got.kind in ("ok", "unknown"):
                return GOING, row                # unknown: it may be there, so it counts as there until it is read
            # Google said no, so nothing is on the event and this tap has sent nothing.
            out = {**row, "wrote": False} if got.kind == "changed" else {**row, "state": "failed", "why": "calendar"}
            self._swap(base, row, out)
            row = out
            if got.kind != "changed":
                log.warning("Google didn't take an answer to an invitation (%s)", got.kind)
                break
        return NOT_WRITTEN, row

    # -- how it went --------------------------------------------------------------------------------
    def look(self, now: datetime) -> None:
        """Each turn of the sync. Never raises."""
        if self._looked is not None and timedelta(0) <= now - self._looked < EVERY:
            return
        self._looked = now
        try:
            rows = self._rows()
        except Exception as e:                   # noqa: BLE001: the sync goes on whatever happens here
            log.warning("his answers to invitations couldn't be read (%s); tried again", type(e).__name__)
            return
        for base, row in rows.items():
            try:
                age = now - datetime.fromisoformat(row["at"])
                if row["state"] == "out" or row["state"] == "unsure" and age < LATE:
                    self._settle(base, row, now)
                elif age > KEEP:
                    self._swap(base, row, None)
            except Exception as e:               # noqa: BLE001: nor does one stop the others
                log.warning("how an answer to an invitation went couldn't be read (%s); tried again", type(e).__name__)

    def _settle(self, base: str, row: dict, now: datetime) -> None:
        def ends(state: str, **why) -> None:
            if state != row["state"]:
                self._swap(base, row, {**row, "state": state, **why})
        age = now - datetime.fromisoformat(row["at"])
        late = age >= SETTLE
        if not row.get("wrote"):
            if late:
                ends("failed", why="calendar")   # the App stopped after the claim: nothing was written, so nothing went
            return
        kind, e = self.google.look(self.sync.address_fn() or "", row["event"])
        if kind == "gone" or (kind == "ok" and e.get("status") == "cancelled"):
            ends("gone")
        elif kind == "ok" and _status(e) == ANSWERS[row["answer"]]:
            ends("sent")
        elif kind == "ok" and late:
            ends("unsure")                       # it may have gone before another answer
        elif kind == "unknown" and age >= LATE:
            ends("unsure")                       # not read for an hour: he can answer again

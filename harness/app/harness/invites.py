"""His answer to an invitation, tapped on his site: Yes, Maybe or No.

The tap is one of site_taps.py, of the kind "invitation": what it is on, the answer, and that it is his are checked there.
Its id says which event of his page it is, and whether it answers this one or every one (`tap_id`).

Who sets the answer is `road`'s to say, in one place. "app": this App itself, once a live test showed that Google lets
it and that whoever invited him is told (PROOF). "script": it leaves a private mark on his copy of the event, and the
script in his Google account (family-calendar/work-holds/Reply.gs) answers and takes the mark off, once for an id. It
takes only a mark signed with a secret kept here (`secret`): the Google key alone can't write one that counts. So that
nobody ever gets two mails for one tap:

- a tap's place as the one answer out for that event is claimed in the write that keeps the tap, before Google is asked
  anything; a mark is never written a second time, whatever Google said;
- while an answer to an event or its series may still go out, no other tap for it is taken;
- it "went" only once the event itself is read back with the answer he tapped on it;
- it "didn't go" only once the mark is read as gone: the script says it sent nothing, or its whole time for one is over
  and no answer is there. With another answer there, or on the "app" road, it isn't confirmed ("unsure").

Logs hold no title and no name: whoever invites him writes those.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
from datetime import datetime, timedelta
from typing import Callable

from .commands import is_paused
from .discord_api import escape
from .google_cal import _when
from .site_days import PLACE_MAX, TITLE_MAX, _line, _name, _span        # an event is called here what his page calls it
from .site_taps import Offer, Tap, Word
from .sync_model import PERSONAL, Src

log = logging.getLogger("harness.invites")

OPTION, PROOF = "invitations", "invite_alone"
A_DAY = 20                                   # answers sent in a day, at most; the script keeps the same number
ASK, MARK, DONE = "cainAsk", "cainReply", "cainReplied"      # Reply.gs: REPLY_ASK, REPLY_MARK, REPLY_DONE
OFF = {"extendedProperties": {"private": {ASK: None, MARK: None}}}
NOT_PEOPLE = (".gserviceaccount.com", "calendar.google.com")     # a program; a group's, a room's or a feed's calendar
SCOPES = {"one": "This one", "all": "Every one"}
ANSWERS = {"yes": "accepted", "maybe": "tentative", "no": "declined"}
SAID = {"ACCEPTED": "yes", "TENTATIVE": "maybe", "DECLINED": "no"}
SETTLE = timedelta(minutes=5)                # the script looks every minute; past this its mark is taken back
MARK_LIFE = timedelta(minutes=13)            # it drops one over 10 minutes old, takes one 2 minutes ahead
SOON = timedelta(minutes=2)                  # "sending" until then, "checking" after
LATE = timedelta(hours=1)                    # how long one that didn't go is still read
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


def road(data_dir: str, ledger) -> str:
    """Who sets his answer: "app" once the live test proved it, else "script" once that option says the script's job is
    in, else "" (no buttons on his site). "off" stops both. Only `_write` differs between the two."""
    try:
        with open(os.path.join(data_dir, "options.json"), encoding="utf-8") as f:
            option = json.load(f).get(OPTION)
    except (OSError, ValueError, AttributeError):
        return ""
    if option == "off":
        return ""
    return "app" if ledger.get_meta(PROOF) == "yes" else "script" if option == "script" else ""


def answer_body(e: dict, status: str) -> dict:
    """His own entry with the new answer, and no other guest: all that Google is asked to change."""
    me = next(a for a in e["attendees"] if a.get("self"))
    return {"attendees": [{**me, "responseStatus": status}], "attendeesOmitted": True}


def secret(data_dir: str) -> str:
    """What the marks are signed with, made here once; the same text goes into the script's own properties. Apart from
    the Google key, never in the options (Home Assistant shows those) and never in the log. "" when it can't be had."""
    path = os.path.join(data_dir, "invite-secret")

    def read() -> str:
        try:
            with open(path, encoding="ascii") as f:
                got = f.read().strip()
            return got if len(got) >= 32 else ""
        except FileNotFoundError:
            return ""
    try:
        if not read():
            fresh = f"{path}.{secrets.token_hex(4)}"
            with os.fdopen(os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="ascii") as f:
                f.write(secrets.token_hex(32))
            os.replace(fresh, path)
        return read()
    except (OSError, ValueError) as e:
        log.warning("the secret for answering invitations can't be read or made (%s): nothing is answered", type(e).__name__)
        return ""


def signature(key: str, mark: dict) -> str:
    """Over everything the mark says; the script works out the same."""
    text = "\n".join(["heycain-mark v1", *(str(mark[k]) for k in ("id", "answer", "scope", "event", "at"))])
    return hmac.new(key.encode(), text.encode(), hashlib.sha256).hexdigest()


def tap_id(k: str, scope: str) -> str:
    """The thing a tap is on: `k`, the event's in the days his page shows (site_days.py), and this one or every one."""
    return f"{k}-{scope}"


def strings(title: str, start: str, end: str, place: str, who: str, scope: str, whole: bool) -> tuple[str, ...]:
    """What his page shows of an invitation he answers, as the days say it; surface/shared/invite.ts makes the same."""
    return (title, start, end, place, who, *([SCOPES[scope]] if whole else []), "Answers: Yes / Maybe / No")


def _private(event: dict) -> dict:
    return (event.get("extendedProperties") or {}).get("private") or {}


def _status(event: dict) -> str:
    return next((str(a.get("responseStatus") or "") for a in event.get("attendees") or [] if a.get("self")), "")


def _guest(event: dict, mine=frozenset()) -> bool:
    """An event another person invited him to: the only kind that is answered. Never one that this App's own Google
    account, or any other program's, put on his calendar: whoever has its key could make an invitation from anyone. Nor
    one from a calendar that is no person, from Gmail's own events, or from an address of his (`mine`)."""
    maker, host = (str((event.get(who) or {}).get("email") or "").strip().lower() for who in ("creator", "organizer"))
    return event.get("status") != "cancelled" and not (event.get("organizer") or {}).get("self") and bool(_status(event)) \
        and bool(maker and host) and not (maker.endswith(NOT_PEOPLE) or host.endswith(NOT_PEOPLE)) and host not in mine \
        and event.get("eventType", "default") == "default" and not event.get("privateCopy")


def _who(event: dict) -> str:
    """Who invited him, by the name on it and never an address, or ""."""
    return _line(str((event.get("organizer") or {}).get("displayName") or ""), 80)


class Invites:
    """invite:<the event's or its series' id> in the ledger's meta is the last tap for it. Taps come in the controller's one
    thread (site_taps.Kind), `look` in the sync's: each write of a row is made only while the row is as it was read."""

    def __init__(self, sync, road: Callable[[], str], key: Callable[[], str]):
        self.sync, self.ledger, self.google = sync, sync.ledger, sync.google
        self.road, self.key = road, key
        self._looked: datetime | None = None
        self.me: Callable[[], set] = lambda: set()       # his own addresses, lower-cased; set by the caller

    def _by(self) -> str:
        """The road, read once a call."""
        road = self.road()
        return road if road == "app" or road == "script" and self.key() else ""

    def on(self) -> bool:
        return bool(self._by())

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
        `one` when only this day can be answered, and for his last tap `st` how it went, `why` when it didn't, `w` what he
        tapped."""
        if not self.on():
            return lambda src: None
        raws, rows, now, mine = self.sync.store.source(PERSONAL), self._rows(), self.ledger.now(), self.me()

        def of(src: Src) -> dict | None:
            got = self._open(src, raws, mine)
            if got is None:
                return None
            base, _, e = got
            whole = bool(e.get("recurrence"))     # a day like the rest of its series, not one changed on its own
            out = {"a": SAID.get(src.partstat.upper(), "none")}
            who = _who(e)
            if who:
                out["o"] = who
            if src.inst and not whole:
                out["one"] = True
            row = rows.get(base)
            if row and row["state"] != "gone" and (row["scope"] == "all" and whole or row["k"] == _name(src.key)):
                st = self._state(row, now)
                out.update(st=st, w=row["answer"], **({"why": row["why"]} if row.get("why") and st in ("checking", "failed") else {}))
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
        raws, mine = self.sync.store.source(PERSONAL), self.me()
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
                             _who(e), scope, bool(e.get("recurrence"))), frozenset(ANSWERS))

    def claim(self, tap: Tap, db) -> Word | str:
        got, now, by = self._event(tap.id), self.ledger.now(), self._by()
        if got is None or not by:
            return CHANGED
        base, day, scope, src, _ = got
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
             "by": by, "state": "out", "at": now.isoformat(), "event": base if scope == "all" else day, "base": base,
             "day": day, "s": _span(src.start, src.end)[0],
             "was": was and {k: v for k, v in was.items() if k != "was"}}), db)
        return (f"your {tap.answer.title()} to \"{escape(_line(src.title, 80) or '(no title)')}\""
                + (", every one," if scope == "all" else "")
                + " is on its way to whoever invited you. If that wasn't you, you can change the answer in your calendar.")

    def act(self, tap: Tap, stands: Callable[[], str]) -> Word:
        row = next((r for r in self._rows().values() if r["id"] == tap.nonce), None)
        if row is None:
            return NOT_WRITTEN
        said, row = self._mark(row["base"], row["day"], row["s"], row, stands)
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

    def _mark(self, base: str, day: str, s: str, row: dict, stands: Callable[[], str]) -> tuple[Word, dict]:
        """What came of the claimed tap, and its row as it stands then."""
        address, mine = self.sync.address_fn() or "", self.me()
        for _ in range(TRIES):
            # The day his page showed, then what the answer goes on: read now.
            kind, e = self.google.look(address, day)
            if kind == "ok" and _guest(e, mine) and self._starts(e) == s and row["scope"] == "all":
                if e.get("recurringEventId") != base:
                    return CHANGED, row
                kind, e = self.google.look(address, base)
            elif kind == "ok" and self._starts(e) != s:
                return CHANGED, row
            if kind == "unknown":
                return NOT_WRITTEN, row
            if kind != "ok" or not _guest(e, mine) or bool(e.get("recurrence")) != (row["scope"] == "all"):
                return CHANGED, row
            at = self.ledger.now()
            if self._live(e, at):
                return BUSY, row                 # left by a tap this App has no record of
            if _status(e) == ANSWERS[row["answer"]]:
                return ALREADY, row
            why = stands()
            if why:
                return Word("refused", f"That answer wasn't sent: {why}."), row
            out = {**row, "at": at.isoformat(), "event": e["id"], "wrote": True}
            if not self._swap(base, row, out):   # before the mark, never after it, and only while the claim holds
                return NOT_WRITTEN, row
            row = out
            got = self._write(address, e, row, at)
            if got.kind in ("ok", "unknown"):
                return GOING, row                # unknown: it may be there, so it counts as there until it is read
            # Google said no, so nothing is on the event and this tap has sent nothing.
            out = {**row, "wrote": False} if got.kind == "changed" else {**row, "state": "failed", "why": "calendar"}
            self._swap(base, row, out)
            row = out
            if got.kind != "changed":
                log.warning("Google didn't take what an answer to an invitation needs (%s)", got.kind)
                break
        return NOT_WRITTEN, row

    def _write(self, address: str, e: dict, row: dict, at: datetime):
        """What the road says, only on the event as just read."""
        if row["by"] == "app":
            return self.google.answer(address, e["id"], answer_body(e, ANSWERS[row["answer"]]), e.get("etag"))
        mark = {"id": row["id"], "answer": row["answer"], "at": round(at.timestamp() * 1000), "scope": row["scope"],
                "event": e["id"]}
        mark["sig"] = signature(self.key(), mark)
        return self.google.change(address, e["id"], {"extendedProperties": {"private": {ASK: "1", MARK: json.dumps(mark)}}},
                                  e.get("etag"))

    @staticmethod
    def _live(e: dict, now: datetime) -> bool:
        """Whether a mark on the event might still be acted on. An old or unreadable one isn't, and is written over."""
        try:
            return now.timestamp() - json.loads(_private(e)[MARK])["at"] / 1000 < MARK_LIFE.total_seconds()
        except (KeyError, TypeError, ValueError):
            return False

    @staticmethod
    def _done(e: dict, tap: str) -> str:
        """What the script noted it did with this tap, or ""."""
        try:
            note = json.loads(_private(e)[DONE])
            return note["result"] if note["id"] == tap else ""
        except (KeyError, TypeError, ValueError):
            return ""

    @staticmethod
    def _starts(e: dict) -> str:
        try:
            start = _when(e["start"])
            return _span(start, start)[0]
        except (KeyError, TypeError, ValueError, AttributeError):
            return ""

    # -- how it went --------------------------------------------------------------------------------
    def look(self, now: datetime) -> None:
        """Each turn of the sync. Never raises."""
        if self._looked is not None and timedelta(0) <= now - self._looked < EVERY:
            return
        self._looked = now
        try:
            for base, row in self._rows().items():
                age = now - datetime.fromisoformat(row["at"])
                if row["state"] == "out" or row["state"] in ("failed", "unsure") and row.get("wrote") \
                        and row.get("why") != "calendar" and age < LATE:
                    self._settle(base, row, now)
                elif age > KEEP:
                    self._swap(base, row, None)
        except Exception as e:                   # noqa: BLE001: the sync goes on whatever happens here
            log.warning("how an answer to an invitation went couldn't be read (%s); tried again", type(e).__name__)

    def _settle(self, base: str, row: dict, now: datetime) -> None:
        def ends(state: str, why: str = "") -> None:
            if (state, why) != (row["state"], row.get("why", "")):
                self._swap(base, row, {**row, "state": state, "why": why})
        age, out = now - datetime.fromisoformat(row["at"]), row["state"] == "out"
        if not row.get("wrote"):
            if age >= SETTLE:
                ends("failed", "calendar")       # the App stopped after the claim: nothing was written, so nothing went
            return
        address = self.sync.address_fn() or ""
        kind, e = self.google.look(address, row["event"])
        if kind == "gone" or (kind == "ok" and e.get("status") == "cancelled"):
            ends("gone")
            return
        if kind != "ok":
            return                               # not read says nothing: it stays "checking"
        if _private(e).get(MARK) or _private(e).get(ASK):
            if out and age >= SETTLE:
                # The script never came. Only on the event as just read, as the script does: one of the two is first.
                self.google.change(address, row["event"], OFF, e.get("etag"))
                ends("out", "script")
            return
        said = self._done(e, row["id"])
        if _status(e) == ANSWERS[row["answer"]]:
            # The script sent nothing for it, and he answered another way: nothing is said of the tap.
            ends("gone" if said and said != "sent" else "sent")
        elif said == "sent":
            ends("changed")                      # it went, and the event or his answer changed after
        elif out and (said or age >= (MARK_LIFE if row["by"] == "script" else SETTLE)):
            # Nothing can go any more. Another answer stands, or the App wrote it itself: it may have gone before that.
            if not said and (row["by"] == "app" or _status(e) in ANSWERS.values()):
                ends("unsure")
                return
            # One the script wouldn't send is for him to answer himself.
            why = "script" if said.startswith("refused") else row.get("why", "")
            ends("failed", why)
            log.warning("an answer to an invitation didn't go through%s", ": " + said if said else
                        ": the script in his Google account didn't come for it" if why else "")

"""His answer to an invitation, tapped on his site: Yes, Maybe or No.

The tap comes as a signed site message (site_words.py checks the signature, the device and the send time). Its one-time
id is no random number but `tap_id`: a hash over the device, the time, the event as his page showed it (its key and
start), this one or every one, and the answer. So his device's signature covers all of those: the link can't turn a No
into a Yes or point it at another event, and one tap is one answer to one event.

Who sets the answer is `road`'s to say, in one place. "app": this App itself, once a live test showed that Google lets
it and that whoever invited him is told (PROOF). "script": it leaves a private mark on his copy of the event, and the
script in his Google account (family-calendar/work-holds/Reply.gs) answers and takes the mark off. The
mark's id is the tap's, and the script sends once for an id. It takes only a mark signed with a secret kept in a file
of its own here (`secret`): whoever holds the Google key alone can write a mark, but not one that counts. So that
nobody ever gets two mails for one tap:

- a tap is written down before its mark is, a mark is never written a second time, whatever Google said to the first,
  and a tap that was refused stays refused;
- while an answer to an event or its series may still go out, no other tap for it is taken;
- it "went" only once the event itself is read back with his answer on it;
- it "didn't go" only once the mark is read as gone: the script says it sent nothing, or never came within SETTLE and
  this App took the mark back. The script can't send without the mark, whatever either clock says.

Logs and the words for Cain hold no title and no name: whoever invites him writes those.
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
from .google_cal import _when
from .site_days import _line, _name, _span        # an event is called here what his page calls it
from .sync_model import PERSONAL, Src

log = logging.getLogger("harness.invites")

OPTION, PROOF = "invitations", "invite_alone"
A_DAY = 20                                   # answers sent in a day, at most; the script keeps the same number
ASK, MARK, DONE = "cainAsk", "cainReply", "cainReplied"      # Reply.gs: REPLY_ASK, REPLY_MARK, REPLY_DONE
OFF = {"extendedProperties": {"private": {ASK: None, MARK: None}}}
ANSWERS = {"yes": "accepted", "maybe": "tentative", "no": "declined"}
SAID = {"ACCEPTED": "yes", "TENTATIVE": "maybe", "DECLINED": "no"}
SETTLE = timedelta(minutes=5)                # the script looks every minute; past this its mark is taken back
MARK_LIFE = timedelta(minutes=13)            # it drops a mark over 10 minutes old, and takes one up to 2 minutes ahead
SOON = timedelta(minutes=2)                  # "sending" until then, "checking" after
KEEP = timedelta(days=1)                     # how long the page still shows how an answer went
TAPS_KEEP = timedelta(days=2)                # a tap's id, long after its message is too old to be taken
EVERY = timedelta(seconds=15)                # how often an answer on its way is looked at
TRIES = 3                                    # when the event changed between the read and the write

# What came of a tap, in words for him: Cain's link puts them in his talk as they are, unless it went or stood already.
GOING = ("sending", "Your answer is on its way. Your calendar page shows when it has gone.")
ALREADY = ("same", "Your calendar already has that answer, so nothing was sent.")
BUSY = ("refused", "That answer wasn't sent: another one to this invitation is still on its way. Once your calendar page "
                   "shows how that one went, you can answer again.")
OLDER = ("refused", "That answer wasn't sent: you tapped another one after it.")
CHANGED = ("refused", "That answer wasn't sent: the invitation isn't what your page showed any more. The page has it as "
                      "it is now in a few minutes.")
FULL = ("refused", f"That answer wasn't sent: {A_DAY} went from your site in the last day, and Harness stops there.")
STOPPED = ("refused", "That answer wasn't sent: calendar work is stopped.")
NOT_WRITTEN = ("error", "That answer wasn't sent: your calendar couldn't be reached. You can answer again.")
NO_TAP = "That answer wasn't sent: it doesn't match an invitation on your calendar as it is now."
NOT_CLEARED = ("That answer wasn't sent: this device isn't cleared to change your calendar yet. A message in your Discord "
               "DM asks for a thumbs up, once for each device. After it, you can answer again here.")
NOT_ADDED = "That answer wasn't sent: this device isn't added to your site now."


def road(data_dir: str, ledger) -> str:
    """Who sets his answer: "app" once the live test proved it, else "script" once that option says the script's job is
    in, else "" (no buttons on his site). The option's "off" stops both. `_write` is all that differs between the two:
    with "app" there is no mark, and the rest, down to reading the answer back before "it went", is the same."""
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


def tap_id(device: str, at: datetime, k: str, s: str, scope: str, answer: str) -> str:
    """The one-time id his page gives the message: `k` and `s` are the event's in the days it shows (site_days.py)."""
    parts = ["heycain-invite v1", device, str(round(at.timestamp() * 1000)), k, s, scope, answer]
    return hashlib.sha256("\n".join(parts).encode()).hexdigest()[:32]


def _private(event: dict) -> dict:
    return (event.get("extendedProperties") or {}).get("private") or {}


def _status(event: dict) -> str:
    return next((str(a.get("responseStatus") or "") for a in event.get("attendees") or [] if a.get("self")), "")


def _guest(event: dict, alone: bool = False) -> bool:
    """Someone else's event that he is on: the only kind that is answered. Never one that this App's own Google
    account, or any other program's, put on his calendar: whoever has its key could make an invitation from anyone.
    `alone`: one that names no maker counts too, for on that road the key needs no invitation of its own to answer."""
    maker = str((event.get("creator") or {}).get("email") or "")
    return event.get("status") != "cancelled" and not (event.get("organizer") or {}).get("self") and bool(_status(event)) \
        and bool(maker or alone) and not maker.lower().endswith(".gserviceaccount.com") and not event.get("privateCopy")


class Invites:
    """A row in the ledger's meta, invite:<the event's or its series' id>, is the last tap for it."""

    def __init__(self, sync, road: Callable[[], str], key: Callable[[], str]):
        self.sync, self.ledger, self.google = sync, sync.ledger, sync.google
        self.road, self.key = road, key
        self._looked: datetime | None = None

    def on(self) -> bool:
        return self.road() == "app" or self.road() == "script" and bool(self.key())

    # -- what his page is told -------------------------------------------------------------------
    def _rows(self) -> dict[str, dict]:
        return {r["key"][7:]: json.loads(r["value"]) for r in
                self.ledger.db.execute("SELECT key, value FROM meta WHERE key LIKE 'invite:%'")}

    def _put(self, base: str, row: dict) -> None:
        with self.ledger.tx() as db:
            self.ledger.set_meta(f"invite:{base}", json.dumps(row), db)
            self.ledger.event("invite", {"state": row["state"], "why": row.get("why", "")}, db=db)

    def _open(self, src: Src, raws: dict) -> tuple[str, str, dict] | None:
        """For an event someone else invited him to: the id of the event or its series, this day's own id, and the
        raw event. None for any other."""
        if src.cal != PERSONAL or src.ours or src.cancelled or not src.partstat or src.ext_id not in raws:
            return None
        e = json.loads(raws[src.ext_id].raw)
        if not _guest(e, self.road() == "app"):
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
        raws, rows, now = self.sync.store.source(PERSONAL), self._rows(), self.ledger.now()

        def of(src: Src) -> dict | None:
            got = self._open(src, raws)
            if got is None:
                return None
            base, _, e = got
            out = {"a": SAID.get(src.partstat.upper(), "none")}
            who = _line(str((e.get("organizer") or {}).get("displayName") or ""), 80)
            if who:
                out["o"] = who
            if src.inst and base not in raws:
                out["one"] = True
            row = rows.get(base)
            if row and row["state"] != "gone" and (row["scope"] == "all" or row["k"] == _name(src.key)):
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
    def find(self, signed) -> tuple | None:
        """The one event, scope and answer a signed site message's id fits, or None: it is no tap on an invitation. Its
        words must be the very ones his device signed too (site_words.said_digest), so that all of it is his."""
        if not signed.bound or not self.on():
            return None
        raws = self.sync.store.source(PERSONAL)
        for src in (self.sync.last_sources or self.sync.plan_now(self.ledger.now())[1]).values():
            got = self._open(src, raws)
            if got is None:
                continue
            k, s = _name(src.key), _span(src.start, src.end)[0]
            for scope in ("one", "all") if src.inst else ("one",):
                for answer in ANSWERS:
                    if tap_id(signed.device, signed.at, k, s, scope, answer) == signed.nonce:
                        return *got[:2], k, s, scope, answer, _line(src.title, 80) or "(no title)"
        return None

    def said(self, message: str) -> tuple[str, str] | None:
        """What came of the tap that came as this copy, or None. The link asks again when an answer of this App's got
        lost, maybe after the tap is too old to be read."""
        had = self.ledger.get_meta(f"invite_tap:{self.ledger.get_meta(f'invite_msg:{message}')}")
        return tuple(had.split(" ", 2)[1:]) if had else None

    def take(self, signed, stands: Callable[[], str] = lambda: "", message: str = "",
             told: str = "") -> tuple[str, str] | None:
        """A signed site message, checked and his: what came of it, or None when it is no answer to an invitation.
        `stands` says, right before the mark is written, why his device no longer counts, or "". `message`: its copy.
        `told`: this App's own line about an answer on its way, kept until Discord took it (controller._site_tell)."""
        found = self.find(signed)
        if found is None:
            return None
        base, day, k, s, scope, answer, _ = found
        key, row, now = f"invite_tap:{signed.nonce}", self._rows().get(base), self.ledger.now()
        had = self.ledger.get_meta(key)
        if had is not None:
            return tuple(had.split(" ", 2)[1:])
        if row and row["id"] == signed.nonce:
            said = GOING                         # the App stopped right after it wrote this tap down
        elif is_paused(self.ledger):
            said = STOPPED
        elif row and row["state"] == "out":
            said = BUSY
        elif row and signed.at < datetime.fromisoformat(row["tapped"]):
            said = OLDER
        elif self.ledger.db.execute("SELECT count(*) FROM meta WHERE key LIKE 'invite_tap:%' AND value > ? AND value LIKE "
                                    "'% sending %'", ((now - timedelta(days=1)).isoformat(),)).fetchone()[0] >= A_DAY:
            said = FULL
        else:
            said = self._mark(base, day, s, {
                "id": signed.nonce, "k": k, "scope": scope, "answer": answer, "tapped": signed.at.isoformat(),
                "state": "out"}, stands)
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key LIKE 'invite_tap:%' AND value < ?", ((now - TAPS_KEEP).isoformat(),))
            self.ledger.set_meta(key, f"{now.isoformat()} {' '.join(said)}", db)
            db.execute("DELETE FROM meta WHERE key LIKE 'invite_msg:%' AND NOT EXISTS "
                       "(SELECT 1 FROM meta t WHERE t.key = 'invite_tap:' || meta.value)")
            if message:
                self.ledger.set_meta(f"invite_msg:{message}", signed.nonce, db)
            if told and said == GOING:
                self.ledger.set_meta(f"site_tell:invite:{signed.nonce}", json.dumps({"text": told, "at": now.isoformat()}), db)
        log.info("an answer to an invitation: %s", said[0])
        return said

    def _mark(self, base: str, day: str, s: str, row: dict, stands: Callable[[], str]) -> tuple[str, str]:
        address, alone = self.sync.address_fn() or "", self.road() == "app"
        for _ in range(TRIES):
            # The day as his page showed it, then what the answer goes on: read now, not from the last sync.
            kind, e = self.google.look(address, day)
            if kind == "ok" and _guest(e, alone) and self._starts(e) == s and row["scope"] == "all":
                if e.get("recurringEventId") != base:
                    return CHANGED
                kind, e = self.google.look(address, base)
            elif kind == "ok" and self._starts(e) != s:
                return CHANGED
            if kind == "unknown":
                return NOT_WRITTEN
            if kind != "ok" or not _guest(e, alone) or bool(e.get("recurrence")) != (row["scope"] == "all"):
                return CHANGED
            at = self.ledger.now()
            row = {**row, "at": at.isoformat(), "event": e["id"]}
            if self._live(e, at):
                return BUSY                      # left by a tap this App has no record of
            if _status(e) == ANSWERS[row["answer"]]:
                self._put(base, {**row, "state": "sent"})
                return ALREADY
            why = stands()
            if why:
                return "refused", f"That answer wasn't sent: {why}."
            self._put(base, row)                 # before the mark, never after it
            got = self._write(address, e, row, at)
            if got.kind in ("ok", "unknown"):
                return GOING                     # unknown: it may be there, so it counts as there until it is read
            # Google said no, so nothing is on the event and this tap can send nothing.
            self._put(base, {**row, "state": "failed", "why": "calendar"})
            if got.kind != "changed":
                log.warning("Google didn't take what an answer to an invitation needs (%s)", got.kind)
                return NOT_WRITTEN
        return NOT_WRITTEN

    def _write(self, address: str, e: dict, row: dict, at: datetime):
        """What `road` says, only on the event as just read."""
        if self.road() == "app":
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
                if row["state"] == "out":
                    self._settle(base, row, now)
                elif now - datetime.fromisoformat(row["at"]) > KEEP:
                    with self.ledger.tx() as db:
                        # Only the row just read: a tap taken meanwhile keeps its own.
                        db.execute("DELETE FROM meta WHERE key=? AND value=?", (f"invite:{base}", json.dumps(row)))
        except Exception as e:                   # noqa: BLE001: the sync goes on whatever happens here
            log.warning("how an answer to an invitation went couldn't be read (%s); tried again", type(e).__name__)

    def _settle(self, base: str, row: dict, now: datetime) -> None:
        address, over = self.sync.address_fn() or "", now - datetime.fromisoformat(row["at"]) >= SETTLE
        kind, e = self.google.look(address, row["event"])
        if kind == "gone" or (kind == "ok" and e.get("status") == "cancelled"):
            self._put(base, {**row, "state": "gone"})
            return
        if kind != "ok":
            return                               # not read says nothing: it stays "checking"
        if _private(e).get(MARK) or _private(e).get(ASK):
            if over:
                # The script never came for it. No version check: only this App writes the mark, and none while this
                # tap is out, so the mark there is this tap's or gone. The next look reads what stands then.
                self.google.change(address, row["event"], OFF, None)
                if not row.get("why"):
                    self._put(base, {**row, "why": "script"})
            return
        said = self._done(e, row["id"])
        if _status(e) == ANSWERS[row["answer"]]:
            self._put(base, {**row, "state": "sent", "why": ""})
        elif said == "sent":
            self._put(base, {**row, "state": "changed", "why": ""})      # it went, and the event or his answer changed after
        elif said or over:
            # The mark is off, so nothing can go any more. One the script wouldn't send is for him to answer himself.
            why = "script" if said.startswith("refused") else row.get("why", "")
            self._put(base, {**row, "state": "failed", "why": why})
            log.warning("an answer to an invitation didn't go through%s", ": " + said if said else
                        ": the script in his Google account didn't come for it" if why else "")

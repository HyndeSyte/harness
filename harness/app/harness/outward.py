"""Outward actions, recorded apart from the ledger (0.29.0).

What Harness sends out (a message to him through Cain's link, a write or delete on a calendar) is noted in one
append-only file beside the ledger, before it goes and again with its outcome. Nothing that rewinds or swaps the
ledger rewinds it, and every version from 0.29.0 reads its one line shape (FORMAT): there a message it shows sent
is not sent again (Outbox._deliver asks here first). Earlier versions don't read it; the link's own check stands.

A line: {"f": 1, "at": <seconds>, "key": ..., "kind": "message"|"google"|"caldav", "state": ..., "ref": ...}.
States: pending, done, refused (answered no), unknown (no answer, or a calendar write's 408 or 5xx: it may have
gone; 0.29.2 keeps that status in "status", with no ref, a field 0.29.0 and 0.29.1 ignore, so they read the line
whole); a key's newest line is its state, except that a done line is never replaced by a later non-done one for the same key (in memory and when
the file is read again), so an overlapping attempt that timed out can't undo a confirmed send. No text, address or
URL is written: a message's key is "outbox-" and the random token minted with its outbox row when the row was
queued (Outbox._mark), so a rewound ledger queuing that same row again matches it and a new row never does; a
calendar write's key is a hash.

Horizon: at each start, a settled line (done or refused) whose time is more than KEEP_S (400 days) before now is
dropped; pending and unknown lines, and lines that aren't whole records, are never dropped. The tidy is skipped
when its cutoff would be later than the newest line's time (a clock that jumped forward). So a message is guarded
against a resend for 400 days after its outcome was noted, and never less.

Recording never stops a start or a send: what can't be read or written is counted, logged in fixed words, and
the action goes on as before.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
from typing import Any, Callable

log = logging.getLogger("harness.outward")

FORMAT = 1
NAME = "outward.jsonl"
KEEP_S = 400 * 86400         # a settled (done or refused) line older than this is dropped at the next start
RECENT_S = 86400             # unsettled() counts only what was noted this recently
READS = frozenset({"GET", "HEAD", "PROPFIND", "REPORT"})
WRITES = frozenset({"PATCH", "PUT", "POST", "DELETE"})   # only these are unknown on a 408 or 5xx
OPEN = ("pending", "unknown")
SETTLED = ("done", "refused")
STATES = ("pending", "done", "refused", "unknown")
KINDS = ("message", "google", "caldav")
MAX_ID = 2 ** 63 - 1          # the largest whole number SQLite holds


def message_id(v: Any) -> bool:
    """A real message id: a whole number above zero that the ledger's column can hold."""
    return type(v) is int and 0 < v <= MAX_ID


MAX_AT = 10 ** 11                       # seconds: past any real clock; compared exactly, never made a float (NaN fails too)


def _whole(line: Any) -> bool:
    """A whole record of this format, checked before anything is indexed: the exact format id (a bool is not 1),
    a finite time, a key, a known kind and state, and the reference its state allows: a message's id on done
    and nothing otherwise; a calendar answer's HTTP status on done or refused and nothing otherwise. A "status"
    (0.29.2: a calendar write's 408 or 5xx, on unknown) must be one; older versions don't look at it."""
    if type(line) is not dict or type(line.get("f")) is not int or line["f"] != FORMAT:
        return False
    at, ref, state = line.get("at"), line.get("ref"), line.get("state")
    if type(at) not in (int, float) or not 0 <= at <= MAX_AT or type(line.get("key")) is not str or not line["key"]:
        return False
    if line.get("kind") not in KINDS or state not in STATES:
        return False
    if line["kind"] == "message":
        return message_id(ref) if state == "done" else ref is None
    if "status" in line and not (state == "unknown" and _status(line["status"])):
        return False
    return _status(ref) if state in ("done", "refused") else ref is None


def _status(v: Any) -> bool:
    return type(v) is int and 100 <= v <= 599


class _Duplicate(ValueError):
    pass


def _pairs(pairs: list) -> dict:
    """A JSON object with a field named twice is not a record: which value counts would be a guess."""
    out: dict = {}
    for k, v in pairs:
        if k in out:
            raise _Duplicate(k)
        out[k] = v
    return out


def _constant(name: str):
    raise ValueError(name)                   # NaN, Infinity, -Infinity: never a time or an id


def _parse(text: bytes) -> Any:
    return json.loads(text.decode("utf-8"), object_pairs_hook=_pairs, parse_constant=_constant)


def _keeps(old: dict | None, new: dict) -> bool:
    """Whether `new` takes the place of `old` as its key's state: anything does, except that a done line is never
    replaced by one that isn't done (an overlapping attempt's timeout or refusal after a confirmed send)."""
    return not (old is not None and old["state"] == "done" and new["state"] != "done")


def _newer(line: Any) -> bool:
    f = line.get("f") if isinstance(line, dict) else None
    return isinstance(f, int) and not isinstance(f, bool) and f > FORMAT


class Record:
    def __init__(self, path: str, now: Callable[[], float] = time.time):
        self.path, self.now = path, now
        self.errors = 0                      # writes and reads of the file that failed
        self.malformed = 0                   # lines at the last start that aren't whole records
        self._lock = threading.Lock()
        self._last: dict[str, dict] = {}
        self._tail_checked = False           # the file's last byte is looked at before this run's first append
        try:
            self._load()
        except Exception as e:               # noqa: BLE001: whatever the file holds, the start goes on
            self.errors += 1
            log.error("the outward record couldn't be read (%s): sends go on", type(e).__name__)

    def _load(self) -> None:
        """Only whole records are used (_whole). A newer format's line is kept unused; a line that isn't a record
        (garbled, not UTF-8, a field of the wrong sort or named twice) is kept, counted, never shown. A settled
        line older than KEEP_S is dropped, unless the newest line is older than that cutoff (the clock jumped)."""
        tmp = self.path + ".tmp"
        try:
            os.remove(tmp)                   # a rewrite cut short at an earlier start
        except OSError:
            pass
        try:
            with open(self.path, "rb") as f:
                raw = f.read().split(b"\n")
        except FileNotFoundError:
            return
        except OSError as e:
            return self._failed("read", e)
        read: list[tuple[bytes, Any, bool]] = []
        for text in raw:
            if not text.strip():
                continue
            try:                             # one line's failure never stops the lines after it
                line = _parse(text)
                ok = _whole(line)
            except Exception:                # noqa: BLE001: not JSON, not UTF-8, a field twice, or too deep to read
                line, ok = None, False
            read.append((text, line, ok))
        cutoff = self.now() - KEEP_S
        newest = max((line["at"] for _, line, ok in read if ok), default=None)
        if newest is not None and cutoff > newest:
            cutoff = None                    # every line would go: the clock jumped forward, so nothing is tidied
        keep, dropped = [], 0
        for text, line, ok in read:
            if ok and cutoff is not None and line["state"] in SETTLED and line["at"] < cutoff:
                dropped += 1
                continue
            keep.append(text)
            if ok:
                if _keeps(self._last.get(line["key"]), line):
                    self._last[line["key"]] = line
            elif not _newer(line):
                self.malformed += 1
        if self.malformed:
            log.error("the outward record holds %d line(s) that can't be read: ignored", self.malformed)
        if dropped:
            try:
                with open(tmp, "wb") as f:
                    f.write(b"".join(t + b"\n" for t in keep))
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(tmp, self.path)
            except OSError as e:
                self._failed("tidy", e)

    def _failed(self, what: str, e: OSError) -> None:
        self.errors += 1
        if self.errors == 1:
            log.error("the outward record couldn't be %s (%s): sends go on, unrecorded", what, type(e).__name__)

    def note(self, key: str, state: str, kind: str, ref: Any = None, status: int | None = None) -> None:
        line = {"f": FORMAT, "at": int(self.now()), "key": key, "kind": kind, "state": state}
        if ref is not None:
            line["ref"] = ref
        if status is not None:
            line["status"] = status
        if not _whole(line):                 # never written or indexed: it wouldn't be read back
            self.errors += 1
            return
        with self._lock:
            if _keeps(self._last.get(key), line):
                self._last[key] = line
            try:
                text = json.dumps(line, separators=(",", ":")) + "\n"
                if not self._tail_checked:
                    text = self._mend_tail() + text
                with open(self.path, "a", encoding="utf-8") as f:
                    f.write(text)
                    f.flush()
                    os.fsync(f.fileno())
                self._tail_checked = True
            except OSError as e:
                self._failed("written", e)

    def _mend_tail(self) -> str:
        """Before this run's first append: a file whose last line was cut short (no newline at its end) gets one
        first, so the torn line never swallows the next record. Looked at until an append succeeds."""
        try:
            with open(self.path, "rb") as f:
                if f.seek(0, os.SEEK_END) == 0:
                    return ""
                f.seek(-1, os.SEEK_END)
                return "" if f.read(1) == b"\n" else "\n"
        except FileNotFoundError:
            return ""

    def done(self, key: str) -> tuple[bool, Any]:
        """(True, the message id) when that key's newest whole line is a message's, done, with a real message id.
        Anything less is not proof it was sent: the send then goes as normal."""
        with self._lock:
            line = self._last.get(key)
        sent = bool(line) and line["kind"] == "message" and line["state"] == "done" and message_id(line.get("ref"))
        return (True, line["ref"]) if sent else (False, None)

    def unsettled(self) -> int:
        """Actions noted within the last day whose outcome isn't known."""
        since = self.now() - RECENT_S
        with self._lock:
            return sum(1 for v in self._last.values() if v["state"] in OPEN and v["at"] >= since)


def recorded(rec: Record | None, kind: str, method: str, url: str, body: bytes | None, call: Callable[[], Any]):
    """A calendar transport's request, noted around the call when it writes (reads are never noted; with no
    record, as in tests, nothing is)."""
    if rec is None or method in READS:
        return call()
    data = body if isinstance(body, bytes) else str(body or "").encode()
    h = hashlib.sha256(f"{method}\0{url}\0".encode() + data).hexdigest()[:24]
    key = f"{kind}-{method.lower()}-{h}"
    rec.note(key, "pending", kind)
    try:
        answer = call()
    except BaseException:
        rec.note(key, "unknown", kind)
        raise
    if kind in ("google", "caldav") and method in WRITES and (answer.status == 408 or answer.status >= 500):
        rec.note(key, "unknown", kind, status=answer.status)   # a calendar write with no clear no: it may have landed
    else:
        rec.note(key, "done" if answer.status < 400 else "refused", kind, answer.status)
    return answer

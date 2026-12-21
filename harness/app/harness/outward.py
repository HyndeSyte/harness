"""Outward actions, recorded apart from the ledger (0.30.0).

What Harness sends out (a message to him through Cain's link, a write or delete on a calendar) is noted in one
append-only file beside the ledger, before it goes and again with its outcome. Nothing that rewinds or swaps the
ledger rewinds it, and every version from 0.30.0 reads its one line shape (FORMAT): there a message it shows sent
is not sent again (Outbox._deliver asks here first). Earlier versions don't read it; the link's own check stands.

A line: {"f": 1, "at": <seconds>, "key": ..., "kind": "message"|"google"|"caldav", "state": ..., "ref": ...}.
States: pending, done, refused (answered no), unknown (no answer: it may have gone); a key's newest line is its
state. No text, address or URL is written: a key is the link's operation id, or a hash for a calendar write.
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
KEEP_S = 30 * 86400          # a settled line older than this is dropped at the next start
RECENT_S = 86400             # unsettled() counts only what was noted this recently
READS = frozenset({"GET", "HEAD", "PROPFIND", "REPORT"})
OPEN = ("pending", "unknown")
STATES = ("pending", "done", "refused", "unknown")


def _whole(line: Any) -> bool:
    """A whole record of this format: every field of the right sort, checked before anything is used."""
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and v == v   # noqa: E731
    ref = line.get("ref") if isinstance(line, dict) else None
    return (isinstance(line, dict) and line.get("f") == FORMAT and num(line.get("at"))
            and isinstance(line.get("key"), str) and bool(line["key"]) and isinstance(line.get("kind"), str)
            and line.get("state") in STATES and (ref is None or (isinstance(ref, int) and not isinstance(ref, bool))))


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
        try:
            self._load()
        except Exception as e:               # noqa: BLE001: whatever the file holds, the start goes on
            self.errors += 1
            log.error("the outward record couldn't be read (%s): sends go on", type(e).__name__)

    def _load(self) -> None:
        """Only whole records are used (_whole). A newer format's line is kept unused; a line that isn't a record
        (garbled, not UTF-8, a field of the wrong sort) is kept, counted, never shown. Past KEEP_S: dropped."""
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
        keep, dropped, cutoff = [], 0, self.now() - KEEP_S
        for text in raw:
            if not text.strip():
                continue
            try:
                line = json.loads(text.decode("utf-8"))
            except ValueError:               # not JSON, or not UTF-8
                line = None
            ok = _whole(line)
            if ok and line["at"] < cutoff:
                dropped += 1
                continue
            keep.append(text)
            if ok:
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

    def note(self, key: str, state: str, kind: str, ref: Any = None) -> None:
        line = {"f": FORMAT, "at": int(self.now()), "key": key, "kind": kind, "state": state}
        if ref is not None:
            line["ref"] = ref
        with self._lock:
            self._last[key] = line
            try:
                with open(self.path, "a", encoding="utf-8") as f:
                    f.write(json.dumps(line, separators=(",", ":")) + "\n")
                    f.flush()
                    os.fsync(f.fileno())
            except OSError as e:
                self._failed("written", e)

    def done(self, key: str) -> tuple[bool, Any]:
        """(True, the message id) when that key's newest line says done with a real message id (a whole number
        above zero). Anything less is not proof it was sent: the send then goes as normal."""
        with self._lock:
            line = self._last.get(key)
        ref = line.get("ref") if line else None
        sent = bool(line) and line["state"] == "done" and isinstance(ref, int) and not isinstance(ref, bool) and ref > 0
        return (True, ref) if sent else (False, None)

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
    rec.note(key, "done" if answer.status < 400 else "refused", kind, answer.status)
    return answer

"""Outward actions, recorded apart from the ledger (0.30.0).

What Harness sends out (a message to him through Cain's link, a write or delete on a calendar) is noted here
before it goes and again once its outcome is known, in one append-only file beside the ledger. It is not part
of the ledger, so nothing that rewinds or swaps the ledger rewinds it, and its lines keep one frozen shape
(FORMAT) that the version before and the version after an install both read. A reinstall of the previous
version's code leaves /data alone, so what was sent is never forgotten, and a message already sent is never
sent again (Outbox._deliver asks here first). The start hands the one Record to the outbox, the calendar
transports and the report (__main__.build).

A line: {"f": 1, "at": <seconds>, "key": ..., "kind": "message"|"google"|"caldav", "state": ..., "ref": ...}.
States: pending (about to go), done, refused (answered no), unknown (no answer: it may have gone). A key's
newest line is its state. No text, address or URL is written: a key is the link's operation id for a message
and a hash for a calendar write. Recording never stops a send: a line that can't be written is counted and
logged, and the action goes on as before.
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


class Record:
    def __init__(self, path: str, now: Callable[[], float] = time.time):
        self.path, self.now = path, now
        self.errors = 0
        self._lock = threading.Lock()
        self._last: dict[str, dict] = {}
        self._load()

    def _load(self) -> None:
        """Read the file whole. Lines this build can't read (garbled, or a newer format) are kept as they are
        and not used; settled lines past KEEP_S are dropped, and the file rewritten when any were."""
        try:
            with open(self.path, encoding="utf-8") as f:
                raw = f.read().splitlines()
        except FileNotFoundError:
            return
        except OSError as e:
            return self._failed("read", e)
        keep, dropped, cutoff = [], 0, self.now() - KEEP_S
        for text in raw:
            try:
                line = json.loads(text)
                ok = line["f"] == FORMAT and isinstance(line["key"], str) and isinstance(line["state"], str)
            except (ValueError, KeyError, TypeError):
                ok = False
            if ok and line.get("at", 0) < cutoff:
                dropped += 1
                continue
            keep.append(text)
            if ok:
                self._last[line["key"]] = line
        if dropped:
            try:
                tmp = self.path + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    f.write("".join(t + "\n" for t in keep))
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
        """(True, its ref) when that key's newest line says done."""
        with self._lock:
            line = self._last.get(key)
        return (True, line.get("ref")) if line and line["state"] == "done" else (False, None)

    def unsettled(self) -> int:
        """Actions noted within the last day whose outcome isn't known."""
        since = self.now() - RECENT_S
        with self._lock:
            return sum(1 for v in self._last.values() if v["state"] in OPEN and v.get("at", 0) >= since)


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

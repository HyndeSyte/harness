"""What this build says about itself, for the Keeper App (0.29.0): GET /report on the handover port (the
internal App network only, no key). The version and build id this process runs, and cheap counts to compare
before and after an install. Numbers and fixed words only: no message, name, address or reason text.

outbox_queued: messages not sent yet. outbox_dead: messages given up on, ever. handover_queue: requests and
taps taken, not yet worked. errors: error lines since this process started. outward_unsettled and
record_errors: outward.py. counts_age_s: the outbox counts' age (read once a minute; null until the first).

status is one word of STATUSES, from Inbox.health(), which only reads; any other value is "unknown", so no reason
or error text can ever be in it. A report only reads: it writes nothing, queues nothing and moves no count or time.
Port 8098 has no "ports:" entry in config.yaml, so it is never mapped to the host: only Apps on the internal App
network reach it.
"""
from __future__ import annotations

import logging
import time

from . import __version__

FORMAT = 1
READ_EVERY_S = 60
STATUSES = frozenset({"ok", "starting", "stuck", "degraded"})


def status_word(value) -> str:
    """One of STATUSES, or "unknown": never free text."""
    return value if type(value) is str and value in STATUSES else "unknown"


class _Errors(logging.Handler):
    def __init__(self):
        super().__init__(logging.ERROR)
        self.n = 0

    def emit(self, record) -> None:
        self.n += 1


ERRORS = _Errors()


def count_errors() -> None:
    """Count error lines from here on (once per process)."""
    root = logging.getLogger()
    if ERRORS not in root.handlers:
        root.addHandler(ERRORS)


class Reporter:
    def __init__(self, monotonic=time.monotonic):
        self.monotonic = monotonic
        self.started = monotonic()
        self.counts: dict[str, int] = {}
        self.read_at: float | None = None
        self.record = None                     # the outward record (outward.py), set at the start

    def read(self, ledger) -> None:
        """The controller's thread, each tick: the outbox counts, at most once a minute. Never raises."""
        now = self.monotonic()
        if self.read_at is not None and now - self.read_at < READ_EVERY_S:
            return
        try:
            rows = ledger.db.execute("SELECT state, COUNT(*) FROM outbox WHERE state IN ('queued','dead')"
                                     " GROUP BY state").fetchall()
        except Exception:                      # noqa: BLE001: a count only; the report then says how old it is
            return
        found = {r[0]: int(r[1]) for r in rows}
        self.counts = {"outbox_queued": found.get("queued", 0), "outbox_dead": found.get("dead", 0)}
        self.read_at = now

    def report(self, inbox=None) -> dict:
        from .calendar_change import app_build
        rec, now = self.record, self.monotonic()
        try:
            health = inbox.health() if inbox is not None else {}
        except Exception:                      # noqa: BLE001: a report never fails on it; the word says so
            health = {}
        return {
            "format": FORMAT, "app": "harness", "version": __version__, "build": app_build(),
            "status": status_word(health.get("status")), "uptime_s": int(now - self.started),
            "invariants": {
                "outbox_queued": self.counts.get("outbox_queued"), "outbox_dead": self.counts.get("outbox_dead"),
                "handover_queue": inbox.pending() if inbox is not None else None,
                "errors": ERRORS.n,
                "outward_unsettled": rec.unsettled() if rec is not None else None,
                "record_errors": rec.errors + rec.malformed if rec is not None else None,
                "counts_age_s": None if self.read_at is None else int(now - self.read_at),
            },
        }

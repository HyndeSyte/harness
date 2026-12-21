"""What this build says about itself, for the Keeper App (0.30.0).

GET /report on the handover port (the internal App network only, no key): the version and build id this
process runs, and a few cheap counts the Keeper can compare before and after an install, since a process can
be up and silently dropping work. Numbers and fixed words only: no message, name, address or reason text.

outbox_queued: messages for him not sent yet. outbox_dead: messages given up on, ever. handover_queue: requests
and taps taken from Cain, not yet worked. errors: error lines logged since this process started.
outward_unsettled: sends and calendar writes of the last day with no known outcome (outward.py).
counts_age_s: how old the two outbox counts are (read once a minute; null, like them, until the first read).
"""
from __future__ import annotations

import logging
import time

from . import __version__

FORMAT = 1
READ_EVERY_S = 60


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
        health = inbox.health() if inbox is not None else {}
        return {
            "format": FORMAT, "app": "harness", "version": __version__, "build": app_build(),
            "status": str(health.get("status", "unknown")), "uptime_s": int(now - self.started),
            "invariants": {
                "outbox_queued": self.counts.get("outbox_queued"), "outbox_dead": self.counts.get("outbox_dead"),
                "handover_queue": inbox.pending() if inbox is not None else None,
                "errors": ERRORS.n,
                "outward_unsettled": rec.unsettled() if rec is not None else None,
                "record_errors": rec.errors if rec is not None else None,
                "counts_age_s": None if self.read_at is None else int(now - self.read_at),
            },
        }

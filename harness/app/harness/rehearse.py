"""A new version's first start, tried while its image is built (0.29.5): the Dockerfile runs `python3 -m harness.rehearse`
and a version that can't start, or can't turn its loop, fails the build. Home Assistant builds before it stops the old
version, so that one goes on answering.

The real main() runs, on empty records and made-up keys in a temporary folder, until the loop has turned TURNS times.
Nothing around it decides the answer: the network is shut, the clock starts at AT and the zone is UTC, so a version that
passed once passes on any day. Not done in LIMIT_S (a start takes seconds) fails too: the update can be tried again.
"""
from __future__ import annotations

import datetime
import faulthandler
import json
import os
import sys
import tempfile
import time
import traceback

TURNS = 5
LIMIT_S = 300
AT = (2026, 6, 10, 15)                             # year, month, day, hour, UTC
# All a listener needs; none of these sends anything. Every other socket event is refused, known or not.
LOCAL = ("socket.__new__", "socket.bind", "socket.gethostname")
AWAY = ("socket.", "subprocess.", "os.system", "os.exec", "os.fork", "os.posix_spawn", "ctypes.")


def shut(event: str, args) -> None:
    if event.startswith(AWAY) and event not in LOCAL:
        raise ConnectionRefusedError(f"rehearsal: no {event}")       # what a caller handles as a network that's down


def set_clock(at: datetime.datetime) -> None:
    """Every way Harness reads the date, before any of it is imported: time.time, datetime.now, date.today."""
    real_dt, real_date, began = datetime.datetime, datetime.date, time.monotonic()
    first = at.timestamp()
    time.time = lambda: first + time.monotonic() - began

    class Is(type(real_dt)):
        def __instancecheck__(cls, x):
            return isinstance(x, cls.__mro__[1])

    class Moment(real_dt, metaclass=Is):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(time.time(), tz)

    class Day(real_date, metaclass=Is):
        @classmethod
        def today(cls):
            return cls.fromtimestamp(time.time())
    datetime.datetime, datetime.date = Moment, Day


def fail(what: str, detail=None) -> None:
    """Names what failed, then the detail (words, or an error for its trace), scrubbed. It ends the build whatever goes
    wrong in here, a scrub that throws included."""
    try:
        print(f"REHEARSAL FAILED: {what}. This version isn't installed.", flush=True)
        from .scrub import scrub
        if detail:
            print(scrub("".join(traceback.format_exception(detail)) if isinstance(detail, BaseException) else detail), flush=True)
    finally:
        os._exit(1)


def _hand_off(step: str, e: BaseException) -> None:
    """Where every catch below ends: the step and the kind of error, in a build that fails."""
    fail(f"{step} failed ({type(e).__name__})", e)


def strict(step):
    """main() logs a step that fails and tries it again; here the first failure is the answer."""
    def run(self):
        from .__main__ import Stop
        try:
            return step(self)
        except Stop:
            raise
        except BaseException as e:                 # noqa: BLE001
            _hand_off(step.__name__, e)
    return run


def rehearse(data: str) -> None:
    from . import __main__ as program, migrate, report
    from .vault import Vault
    keys = {"discord_bot_token": ".".join(("x" * 24, "x" * 6, "x" * 38)), "anthropic_api_key": "sk-ant-" + "x" * 40,
            "openai_api_key": "sk-" + "x" * 40, "family_apple_id": "sam@example.com",
            "family_app_password": "-".join(["abcd"] * 4), "gmail_app_password": "abcd" * 4,
            "family_calendar_url": "https://p01-caldav.icloud.com/1/calendars/x/"}
    for name, value in keys.items():
        Vault(os.path.join(data, "secrets.json")).set_key(name, value, by="rehearsal")
    for name, kept in {"options.json": dict.fromkeys(("calendar_changes", "mail_dates", "mail_judge", "meaning_live"), True),
                       "discord.json": {"discord_owner": "1", "discord_bot": "2", "discord_dm": "3"}}.items():
        with open(os.path.join(data, name), "w", encoding="utf-8") as f:
            json.dump(kept, f)

    turns = {"work": 0, "tick": 0}
    controller = program.Controller
    work, ticked = controller._work, controller.tick

    def worked(self):
        work(self)
        turns["work"] += 1

    def tick(self):
        ticked(self)
        turns["tick"] += 1
        if turns["work"] < turns["tick"]:
            fail("the loop turned without doing its work")
        if turns["tick"] == TURNS:
            waits = self.handovers.migration or migrate.waiting(self.ledger)       # a move that fails only warns
            if waits:
                fail("its records didn't move over", str(waits.get("why") or waits))
            status = self.handovers.reporter.report(self.handovers)["status"]      # what Keeper reads (report.py)
            if status != "ok" or "handover" in self.notes:
                fail(f"it says {status}", str(self.notes.get("handover", "")))
            raise program.Stop()
    controller._work, controller.tick, controller.startup = worked, strict(tick), strict(controller.startup)
    program.degraded = lambda data_dir, port, why, **kw: fail("it started degraded", why)
    if program.main() != 0 or turns["tick"] != TURNS:
        fail("it stopped by itself")
    if report.ERRORS.n:                            # the start, every turn and the stop
        fail(f"{report.ERRORS.n} error line(s) above")


if __name__ == "__main__":
    began = time.monotonic()
    faulthandler.dump_traceback_later(LIMIT_S, exit=True)         # says where it hung, and fails
    os.environ["TZ"] = "UTC"
    if hasattr(time, "tzset"):
        time.tzset()
    set_clock(datetime.datetime.fromisoformat(sys.argv[1]) if len(sys.argv) > 1
              else datetime.datetime(*AT, tzinfo=datetime.timezone.utc))
    sys.addaudithook(shut)
    folder = tempfile.mkdtemp()                    # under TMPDIR, which the Dockerfile removes
    os.environ.update(HARNESS_DATA=folder, HARNESS_PORT="0", HARNESS_FAMILY_PORT="0", HARNESS_HANDOVER_PORT="0")
    try:
        rehearse(folder)
    except BaseException as e:                     # noqa: BLE001
        _hand_off("the rehearsal", e)
    print(f"rehearsal passed: started, and turned its loop {TURNS} times, in {time.monotonic() - began:.1f} seconds", flush=True)
    os._exit(0)

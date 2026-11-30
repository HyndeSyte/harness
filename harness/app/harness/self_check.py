"""The check after every install, run by the specialist itself in the background (0.25.0).

An update must not stop what worked before, so nothing is held after one: no gate closes, no request waits, and the
no-card paths stay as he set them. Every real write keeps its own safety checks (the version it was read at, the
read back, the stale handling), and that is the protection. This check only looks for one thing those can't see
coming: a calendar server that no longer refuses a write sent with an out of date version.

It never writes to his calendars or the shared Family calendar. Per provider:

  * Family: a test calendar of its own on the Family account, on the same server (caldav.CheckCollection: a
    separate collection beside Family, made once, never shared; its test events carry no alarm). On it, the
    conformance item (calendar_change._conform_family, quiet): an edit, a removal and an edit of one day of a series,
    each sent with a version it made out of date itself, must be refused and read back unapplied. Each test event
    carries this run's id (X-HARNESS-SMOKE); the run first sweeps any test event an earlier run left there, and
    afterwards removes its own, selecting by that id, never by title, and lists the calendar again to show them
    gone. If the server won't make a test calendar, Family gets read-only probes only.
  * Gmail: read-only probes only. Harness's Google key has the events scope alone (google_cal.SCOPE), which can't
    make a calendar, and a calendar the service account made would be on its own account, not his.

It runs on a worker thread, every call with a hard limit of CALL_S and the whole run with RUN_S; the main loop only
starts it and reads what it left (tend), never waits on it. A run counts only when every step and its cleanup
finished in one run of the installed build; a restart or an update throws the run away and starts over.

Only a failed check changes anything: a calendar that took an out of date write (or turned down a fresh one) has
its no-card path off (calendar_change.fast_path_ok), its cards say Unprotected, and Cain gets one line naming the
calendar and the step. A pass changes nothing. A calendar that's configured and doesn't answer is tried again
(RETRY_S), never a pass. "Not set up" is only a calendar with no configuration at all.

The install report (Harness's log, lines starting LOG) has three states: passed, failed (with the step), pending
(with the next try).
"""
from __future__ import annotations

import json
import logging
import secrets
import threading
import time
from datetime import datetime, timedelta
from typing import Callable
from zoneinfo import ZoneInfo

from . import caldav, net
from . import calendar_change as cal
from .ledger import Ledger, iso
from .net import TransportError

log = logging.getLogger("harness.self_check")

RECORD = "calendar_self_check"          # {"id", "version", "build", "at", "providers": {p: {...}}}
RELAY = "calendar_self_check_relay"     # [{"key", "text", "at"}]: lines for Cain the link hasn't taken yet
CALL_S = 15                             # every call to a calendar, at most
RUN_S = 180                             # a whole run, at most
RETRY_S = (60, 120, 300, 600, 900, 1800, 3600)   # after no answer: then hourly
RUN_MARK = "sc-"                        # every test event's run id starts with this (X-HARNESS-SMOKE:sc-...)
LOG = "check after install"             # every report line starts with this, for the Ship run
STEP_WORDS = {"test calendar": "making its test calendar", "sweep": "removing test events an earlier run left",
              "conformance": "conformance item", "cleanup": "removing its test events", "read": "read-only probe",
              "settings": "reading its settings", "run": "run"}


class NoAnswer(Exception):
    """The calendar didn't answer (or not in time): tried again, never a pass."""

    def __init__(self, step: str, why: str):
        super().__init__(f"{step}: {why}")
        self.step, self.why = step, why


class Failed(Exception):
    """The calendar answered, and not as it must."""

    def __init__(self, step: str, why: str):
        super().__init__(f"{step}: {why}")
        self.step, self.why = step, why


def record(ledger: Ledger) -> dict:
    return cal._meta_json(ledger, RECORD)


def failed_providers(ledger: Ledger) -> list[str]:
    """The calendars where the check after this install failed: their no-card path is off."""
    got = record(ledger).get("providers") or {}
    return [p for p in cal.SMOKE_PROVIDERS if (got.get(p) or {}).get("state") == "failed"]


def start(ledger: Ledger, version: str, build: str, db) -> dict:
    """At install (migrate.install, in its transaction): a new check, every calendar due now. Nothing else
    changes: no gate, no hold, the no-card paths as they were. A run of an earlier install is thrown away."""
    now = iso(ledger.now())
    rec = {"id": secrets.token_hex(6), "version": version, "build": build, "at": now,
           "providers": {p: {"state": "pending", "tries": 0, "next": now} for p in cal.SMOKE_PROVIDERS}}
    ledger.set_meta(RECORD, json.dumps(rec), db)
    ledger.event("calendar_self_check_start", {"id": rec["id"], "version": version}, db=db)
    return rec


def report(ledger: Ledger) -> tuple[str, str]:
    """The install report: ("passed" | "failed" | "pending" | "", its line)."""
    rec = record(ledger)
    got = rec.get("providers") or {}
    if not got:
        return "", ""
    version = rec.get("version", "")
    failed = [(p, s) for p, s in got.items() if s.get("state") == "failed"]
    if failed:
        return "failed", f"{LOG} {version}: failed. " + "; ".join(
            f"{cal.provider_name(p)} failed at the {s.get('step', '')} step: {s.get('why', '')}" for p, s in failed)
    pending = [(p, s) for p, s in got.items() if s.get("state") == "pending"]
    if pending:
        return "pending", f"{LOG} {version}: pending, not a pass. " + "; ".join(
            f"{cal.provider_name(p)}: " + (f"no answer at the {s['step']} step ({s.get('why', '')}); " if s.get("step")
                                           else "not run yet; ")
            + f"next try at {s.get('next', '')}" for p, s in pending)
    words = {"conformance": "the conformance item on its test calendar", "read-only": "read-only probes only"}
    return "passed", f"{LOG} {version}: passed. " + "; ".join(
        f"{cal.provider_name(p)}: " + ("not set up" if s.get("state") == "not set up" else words.get(s.get("mode"), ""))
        for p, s in got.items())


class _Bounded:
    """Every request a run sends: at most CALL_S each, and nothing past the run's own end (net.deadline shuts the
    socket of a server that answers a byte at a time)."""

    def __init__(self, inner, until: float):
        self.inner, self.until = inner, until

    def request(self, method, url, **kw):
        left = self.until - time.monotonic()
        if left <= 0:
            raise TransportError("timeout", "deadline")          # nothing was sent
        limit = min(CALL_S, left)
        kw["timeout"] = min(kw.get("timeout") or limit, limit)
        with net.deadline(limit):
            return self.inner.request(method, url, **kw)


class SelfCheck:
    def __init__(self, ledger: Ledger, cc):
        self.ledger, self.cc = ledger, cc
        # A line for Cain through his link (LinkChat.relay); the controller sets it. Lines wait in RELAY till then.
        self.relay: Callable[[str], None] | None = None
        self._run: dict | None = None          # the run on its worker thread now, if any
        self._swept = False                    # the first run after a start sweeps Family's test calendar

    # -- each tick: start a run, or read what one left; never wait on it ---------------------------------------------
    def tend(self, *, paused: bool) -> None:
        self.flush()
        run = self._run
        if run is not None:
            if run["done"].is_set():
                self._run = None
                self._take(run)
            elif time.monotonic() > run["until"] + CALL_S:
                # Past its own end and still not back: thrown away, never waited on. Its late answer is ignored.
                self._run = None
                self._take(run, abandoned=True)
            else:
                return
        if paused or self.cc.enabled() is False:
            return                                    # his Stop, or calendar changes switched off: nothing runs
        rec = record(self.ledger)
        if not rec.get("id"):
            return
        now = self.ledger.now()
        due = []
        for p, st in (rec.get("providers") or {}).items():
            if st.get("state") != "pending":
                continue
            try:
                ready = now >= datetime.fromisoformat(st.get("next") or rec["at"])
            except (KeyError, TypeError, ValueError):
                ready = True
            if ready:
                due.append(p)
        if due or not self._swept:
            self._begin(rec, due)

    def wait(self, timeout: float = 10.0) -> bool:
        """Tests only: until the run on its thread is back."""
        run = self._run
        return run is None or run["done"].wait(timeout)

    # -- a run ----------------------------------------------------------------------------------------------------------
    def _begin(self, rec: dict, due: list[str]) -> None:
        """Everything the run needs, read here on the main thread; the worker never touches the ledger."""
        until = time.monotonic() + RUN_S
        settings, skipped = {}, {}
        for p in due:
            try:
                settings[p] = self._settings(p)
            except _NotSetUp:
                skipped[p] = True
        if "family" not in due and not self._swept:
            try:
                settings["family-sweep"] = self._settings("family")
            except _NotSetUp:
                pass
        self._swept = True
        run = {"rec": rec["id"], "id": f"{RUN_MARK}{rec['id']}-{secrets.token_hex(4)}", "until": until,
               "due": due, "out": {}, "done": threading.Event()}
        for p in skipped:
            run["out"][p] = {"state": "not set up"}
        work = {p: s for p, s in settings.items() if s.get("partial") is None}
        for p, s in settings.items():
            if s.get("partial") is not None:
                run["out"][p] = {"state": "pending", "step": "settings", "why": s["partial"]}
        if not work:
            run["done"].set()
            self._take(run)
            return
        t = threading.Thread(target=self._work, args=(run, work), name="self-check", daemon=True)
        self._run = run
        t.start()

    def _settings(self, provider: str) -> dict:
        tz, now = self.cc.tz, self.ledger.now()
        if provider == "gmail":
            from .google_cal import GoogleCalendar
            google = self.cc.google
            configured = bool(google is not None and google.configured())
            try:
                address = self.cc.address() or ""
            except Exception:                     # noqa: BLE001: an address that can't be read is a setting to retry
                address = ""
            if not configured and not address:
                raise _NotSetUp
            partial = None if configured and address else "its Google key or calendar address is missing"
            return {"partial": partial, "google": google, "address": address, "tz": tz, "now": now,
                    "key": google.key() if isinstance(google, GoogleCalendar) else ""}
        client = self.cc.client
        creds = client.credentials() if client is not None else ("", "", "")
        if not any(creds):
            raise _NotSetUp
        partial = None if all(creds) else "its Apple ID, app password or address is missing"
        return {"partial": partial, "transport": client.transport if client else None, "creds": tuple(creds),
                "tz": tz, "now": now}

    def _work(self, run: dict, work: dict) -> None:
        """On the worker thread: each calendar's steps, with no ledger and no waiting main loop."""
        try:
            for p, s in work.items():
                try:
                    if p == "family-sweep":
                        self._family(run, s, sweep_only=True)
                        continue
                    run["out"][p] = (self._gmail if p == "gmail" else self._family)(run, s)
                except NoAnswer as e:
                    run["out"][p] = {"state": "pending", "step": e.step, "why": e.why}
                except Failed as e:
                    run["out"][p] = {"state": "failed", "step": e.step, "why": e.why}
                except Exception as e:            # noqa: BLE001: anything else is no answer yet, never a pass
                    run["out"][p] = {"state": "pending", "step": "run", "why": f"the run broke ({type(e).__name__})"}
        finally:
            run["done"].set()

    def _gmail(self, run: dict, s: dict) -> dict:
        from .google_cal import GoogleCalendar
        google = s["google"]
        # A client of its own, on the same key, with every request bounded (a test's fake calendar is used as is).
        g = GoogleCalendar(_Bounded(google.transport, run["until"]), lambda: s["key"], google.clock) \
            if isinstance(google, GoogleCalendar) else google
        if g.events_between(s["address"], s["now"], s["now"] + timedelta(days=1)) is None:
            raise NoAnswer("read", "its events couldn't be read")
        return {"state": "passed", "mode": "read-only"}

    def _family(self, run: dict, s: dict, *, sweep_only: bool = False) -> dict:
        bounded = _Bounded(s["transport"], run["until"])
        user, password, url = s["creds"]
        test_url = caldav.test_collection_url(url)
        coll = caldav.CheckCollection(bounded, lambda: (user, password, test_url)) if test_url else None
        made = coll.make() if coll is not None else caldav.Outcome("refused")
        if made.kind == "unknown":
            raise NoAnswer("test calendar", "the server didn't answer about its test calendar")
        if made.kind != "ok":
            if sweep_only:
                return {}
            # No test calendar can be made there: read-only probes only, never a write to Family.
            probe = caldav.FamilyCalDav(bounded, lambda: (user, password, url))
            if probe.items_between(s["now"], s["now"] + timedelta(days=1), s["tz"], fresh=True) is None:
                raise NoAnswer("read", "Family's events couldn't be read")
            return {"state": "passed", "mode": "read-only", "why": "no test calendar could be made there"}
        # A sweep of what an earlier run left, by the check's run id only.
        self._remove_tagged(coll, RUN_MARK, "sweep")
        if sweep_only:
            return {}
        failed = None
        try:
            start = (s["now"].astimezone(ZoneInfo(s["tz"])) + timedelta(days=1)).replace(hour=3, minute=0, second=0,
                                                                                         microsecond=0)
            got = self.cc._conform_family(run["id"], secrets.token_hex(8), cal.SMOKE_PREFIX + "safety check", start,
                                          start + timedelta(minutes=15), client=coll, quiet=True)
            kinds = got.get("kinds") or {}
            result = cal._conformance_result(kinds)
            if any(kinds.get(k) == "incompatible" for k in cal.CONFORMANCE_KINDS):
                failed = Failed("conformance", "it turned down a fresh edit sent with the version it had just given ("
                                + cal._answer_words(got.get("answers") or {}) + ")")
            elif result in ("ignored", "partial"):
                which = [k for k in cal.CONFORMANCE_KINDS if kinds.get(k) == "ignored"] or ["remove"]
                failed = Failed("conformance", "it took " + " and ".join(
                    {"edit": "an edit", "remove": "a removal", "instance": "an edit of one day of a series"}[k]
                    for k in which) + " sent with an out of date version")
            elif result != "enforced":
                raise NoAnswer("conformance", got.get("why") or cal._answer_words(got.get("answers") or {}))
        finally:
            # Its own test events, by this run's id, and listed again to show them gone.
            self._remove_tagged(coll, run["id"], "cleanup")
        if failed is not None:
            raise failed
        return {"state": "passed", "mode": "conformance"}

    @staticmethod
    def _remove_tagged(coll, run_id: str, step: str) -> None:
        mark = f"X-HARNESS-SMOKE:{run_id}"
        for _ in range(2):
            got = coll.tagged(mark)
            if got is None:
                raise NoAnswer(step, "its test calendar couldn't be listed")
            if not got:
                return
            for href, etag in got:
                coll.remove_at(href, etag or None)
        if coll.tagged(mark) != []:
            raise NoAnswer(step, "its test events couldn't all be shown gone")

    # -- what a run left, on the main thread ----------------------------------------------------------------------------
    def _take(self, run: dict, abandoned: bool = False) -> None:
        rec = record(self.ledger)
        if rec.get("id") != run["rec"]:
            return                                  # an update since: this run is thrown away
        now = self.ledger.now()
        before = report(self.ledger)
        relay = []
        for p in run["due"]:
            st = rec.setdefault("providers", {}).setdefault(p, {})
            got = run["out"].get(p) if not abandoned else None
            if got is None:
                got = {"state": "pending", "step": "run", "why": f"the run didn't finish within {RUN_S} seconds"}
            if got["state"] == "pending":
                tries = int(st.get("tries") or 0) + 1
                wait = RETRY_S[min(tries - 1, len(RETRY_S) - 1)]
                st.update(state="pending", tries=tries, next=iso(now + timedelta(seconds=wait)),
                          step=got.get("step", ""), why=str(got.get("why", ""))[:300], at=iso(now))
            else:
                st.clear()
                st.update({k: (str(v)[:300] if k == "why" else v) for k, v in got.items()}, at=iso(now))
                if got["state"] == "failed":
                    relay.append((p, got))
        with self.ledger.tx() as db:
            self.ledger.set_meta(RECORD, json.dumps(rec), db)
            for p, got in relay:
                name = cal.provider_name(p)
                self._queue(db, f"failed:{rec['id']}:{p}",
                            f"Harness's check after installing {rec.get('version', '')} failed on {name}, at the "
                            f"{STEP_WORDS.get(got['step'], got['step'])} step: {got.get('why', '')}. {name} changes "
                            "now come on a card for Dane's tap (no change goes through without one there).")
                self.ledger.event("calendar_self_check_failed", {"id": rec["id"], "calendar": p,
                                                                 "step": got["step"]}, db=db)
        if relay:
            self.flush()
        state, line = report(self.ledger)
        if (state, line) != before:
            (log.warning if state in ("failed", "pending") else log.info)("%s", line)

    # -- lines for Cain -------------------------------------------------------------------------------------------------
    def _queue(self, db, key: str, text: str) -> None:
        try:
            got = json.loads(self.ledger.get_meta(RELAY) or "[]")
        except ValueError:
            got = []
        if any(x.get("key") == key for x in got if isinstance(x, dict)):
            return
        got.append({"key": key, "text": text, "at": iso(self.ledger.now())})
        self.ledger.set_meta(RELAY, json.dumps(got), db)

    def flush(self) -> int:
        """Each waiting line goes to Cain through his link, oldest first; one it doesn't take waits for the next
        tick. How many are still waiting."""
        try:
            got = [x for x in json.loads(self.ledger.get_meta(RELAY) or "[]") if isinstance(x, dict)]
        except ValueError:
            got = []
        if not got or self.relay is None:
            return len(got)
        sent = 0
        for x in got:
            try:
                self.relay(str(x.get("text") or ""))
            except Exception as e:                # noqa: BLE001: tried again at the next tick
                log.warning("%s: a line for Cain couldn't go yet: %s", LOG, type(e).__name__)
                break
            sent += 1
        if sent:
            with self.ledger.tx() as db:
                self.ledger.set_meta(RELAY, json.dumps(got[sent:]), db)
        return len(got) - sent


class _NotSetUp(Exception):
    """No configuration at all for that calendar."""


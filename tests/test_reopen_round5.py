"""Harness 0.25.0, review round 5 of the check after installing (pull request 126, superseded).

1. Cleanup on the check's own calendar (owned by Harness's service account, never shared) deletes its test events with
   no version precondition, so a weak or missing version there can't leave a run pending for good. His calendar keeps
   the strong-version rule exactly as before.
2. A 404, a 410 or a cancelled event counts as already gone, so the run completes.
3. A run whose cleanup fails SELF_CHECK_STUCK_AFTER sweeps in a row gets one plain message, once per stuck run.
4. The token that makes and cleans the check calendar carries no subject (no domain-wide delegation).
All names and ids invented.
"""
import base64
import json
from datetime import timedelta
from urllib.parse import parse_qs

import pytest

from harness import calendar_change, google_cal
from harness.net import HttpResponse
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import HAIRCUT, seed_haircut
from test_reopen_after_update import closed_told, run_check
from test_reopen_round4 import _check_cal, _drop_fails, _test_events
from fake_caldav import no_network  # noqa: F401  (autouse)

STUCK_START = "Gmail is still closed after the update."


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _series_fails(m, monkeypatch, times):
    return _drop_fails(m, monkeypatch, lambda uid: bool(m.gmail.events.get(uid, {}).get("recurrence")), times)


def _left_series(m):
    left = [e for e in _test_events(m) if e.get("recurrence")]
    assert len(left) == 1
    return left[0]


def _stuck_told(m):
    m.c.outbox.flush()
    return [t for t in m.seen() if t.startswith(STUCK_START)]


# -- 1. a weak or missing version on the check calendar still completes ---------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["weak", "missing"])
def test_a_loose_version_on_the_check_calendar_is_deleted_without_a_precondition_and_the_run_completes(
        m, monkeypatch, how):
    seed_haircut(m)
    real = m.gmail.drop
    _series_fails(m, monkeypatch, 10 ** 6)
    assert run_check(m, monkeypatch) == []                                 # its teardown and sweep both failed
    series = _left_series(m)
    m.gmail.events[series["id"]]["etag"] = 'W/"7"' if how == "weak" else ""
    drops = []
    monkeypatch.setattr(m.gmail, "drop", lambda a, uid, etag: drops.append((a, uid, etag)) or real(a, uid, etag))
    assert m.cc.sweep_self_check() == 0
    assert drops == [(_check_cal(m), series["id"], None)]                   # no If-Match, on its own calendar only
    assert _test_events(m) == [] and m.cc._self_check_runs() == []
    assert m.ledger.get_meta(calendar_change.SELF_CHECK_SWEEP) is None
    # The check's own retry then passes, and Gmail opens with no tap and nothing said.
    m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S + 1)
    m.c.tick()
    assert m.cc.gmail_check_passed() and _test_events(m) == []
    assert not closed_told(m, "Gmail") and not _stuck_told(m)


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("version", ['W/"7"', "", None])
def test_his_own_calendar_still_refuses_a_cleanup_write_without_a_strong_version(m, monkeypatch, version):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"]
    run_id = "install-oldbuild-gmail-1-0a0b0c0d"
    ev = m.gmail.events[HAIRCUT]
    ev["extendedProperties"] = {"private": {calendar_change.SMOKE_PROP: run_id}}
    ev["etag"] = version
    sent = []
    monkeypatch.setattr(m.gmail, "drop", lambda *a: sent.append(a) or calendar_change.caldav.Outcome("ok"))
    x = {"cal": "gmail", "id": HAIRCUT, "address": GMAIL}
    with pytest.raises(calendar_change.Stopped) as e:
        m.cc._sweep_one(run_id, x, _check_cal(m))
    assert e.value.loose and e.value.unsent and sent == []                  # never sent without its If-Match
    with pytest.raises(calendar_change.Stopped):
        m.cc._gmail_write("drop", GMAIL, HAIRCUT, None, version)
    assert sent == []


# -- 2. 404, 410 and cancelled are gone ----------------------------------------------------------------------------

class _Google:
    """Just enough of Google for one sweep of one test event."""
    def __init__(self, first, drop_out=None, after=("ok", None)):
        self.reads, self.drop_out, self.after, self.drops = [first, after], drop_out, after, []

    def look(self, address, uid):
        return self.reads.pop(0) if self.reads else self.after

    def drop(self, address, uid, etag):
        self.drops.append(etag)
        return self.drop_out


RUN = "install-build-gmail-1-01020304"
CHECK = "abc123@group.calendar.google.com"


def _tagged(**more):
    return {"id": "x1", "etag": 'W/"1"', "extendedProperties": {"private": {calendar_change.SMOKE_PROP: RUN}},
            **more}


@pytest.mark.parametrize("status", [404, 410])
def test_a_delete_answered_404_or_410_on_the_check_calendar_counts_as_gone(m, status):
    kind = "gone" if status == 410 else "denied"                            # as GoogleCalendar._ask gives them
    g = _Google(("ok", _tagged()), google_cal.Outcome(kind, status), after=("unknown", None))
    m.cc.google = g
    assert m.cc._sweep_one(RUN, {"cal": "gmail", "id": "x1", "address": CHECK}, CHECK) is True
    assert g.drops == [None]


@pytest.mark.parametrize("first", [("gone", None), ("ok", _tagged(status="cancelled"))])
def test_a_read_that_says_404_410_or_cancelled_counts_as_gone_with_nothing_sent(m, first):
    g = _Google(first)
    m.cc.google = g
    assert m.cc._sweep_one(RUN, {"cal": "gmail", "id": "x1", "address": CHECK}, CHECK) is True
    assert g.drops == []


def test_a_delete_that_lands_and_reads_back_cancelled_counts_as_gone(m):
    g = _Google(("ok", _tagged()), google_cal.Outcome("ok", 204), after=("ok", _tagged(status="cancelled")))
    m.cc.google = g
    assert m.cc._sweep_one(RUN, {"cal": "gmail", "id": "x1", "address": CHECK}, CHECK) is True


def test_a_delete_with_no_answer_that_still_reads_there_is_left_for_the_next_sweep(m):
    g = _Google(("ok", _tagged()), google_cal.Outcome("unknown"), after=("ok", _tagged()))
    m.cc.google = g
    assert m.cc._sweep_one(RUN, {"cal": "gmail", "id": "x1", "address": CHECK}, CHECK) is False


@pytest.mark.parametrize("status", [404, 410])
def test_googles_read_maps_404_and_410_to_gone(status):
    from test_family_gmail import KEY

    class Transport:
        def request(self, method, url, *, headers=None, body=None, timeout=30, **kw):
            if url == google_cal.TOKEN_URL:
                return HttpResponse(200, {}, json.dumps({"access_token": "tok-abcdefgh", "expires_in": 3600}).encode())
            return HttpResponse(status, {}, b"{}")
    clock = lambda: calendar_change.datetime(2026, 11, 11, 12, tzinfo=calendar_change.timezone.utc)  # noqa: E731
    client = google_cal.GoogleCalendar(Transport(), lambda: KEY, clock)
    assert client.look(CHECK, "x1") == ("gone", None)


# -- 3. one message for a stuck cleanup ----------------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_cleanup_that_keeps_failing_gives_exactly_one_message_once_per_stuck_run(m, monkeypatch):
    seed_haircut(m)
    _series_fails(m, monkeypatch, 10 ** 6)
    assert run_check(m, monkeypatch) == []                                 # one failed sweep after the check
    runs = m.cc._self_check_runs()
    assert len(runs) == 1 and not _stuck_told(m)
    for _ in range(calendar_change.SELF_CHECK_STUCK_AFTER - 2):
        m.cc.sweep_self_check()
    assert not _stuck_told(m)                                              # not yet: one short of the count
    m.cc.sweep_self_check()
    told = _stuck_told(m)
    assert len(told) == 1
    assert "hidden check calendar" in told[0] and "Nothing of yours was written or changed." in told[0]
    assert f"{calendar_change.SELF_CHECK_STUCK_AFTER} times in a row" in told[0]
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    for _ in range(5):                                                     # never repeated for that run
        m.cc.sweep_self_check()
    assert len(_stuck_told(m)) == 1
    stuck = json.loads(m.ledger.get_meta(calendar_change.SELF_CHECK_STUCK))
    assert stuck[runs[0]]["told"] and stuck[runs[0]]["fails"] >= calendar_change.SELF_CHECK_STUCK_AFTER


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_failed_sweep_that_then_works_resets_the_count_and_says_nothing(m, monkeypatch):
    seed_haircut(m)
    real = m.gmail.drop
    _series_fails(m, monkeypatch, 10 ** 6)
    assert run_check(m, monkeypatch) == []
    for _ in range(calendar_change.SELF_CHECK_STUCK_AFTER - 2):
        m.cc.sweep_self_check()
    monkeypatch.setattr(m.gmail, "drop", real)
    assert m.cc.sweep_self_check() == 0
    assert m.ledger.get_meta(calendar_change.SELF_CHECK_STUCK) is None and not _stuck_told(m)


# -- 4. no subject on the check calendar's token ---------------------------------------------------------------------

def _claims(assertion: str) -> dict:
    part = assertion.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def test_the_token_that_makes_and_cleans_the_check_calendar_carries_no_subject():
    from test_family_gmail import KEY
    grants, calls = [], []

    class Transport:
        def request(self, method, url, *, headers=None, body=None, timeout=30, **kw):
            if url == google_cal.TOKEN_URL:
                grants.append(_claims(parse_qs(body.decode())["assertion"][0]))
                return HttpResponse(200, {}, json.dumps({"access_token": f"tok-{len(grants):08d}",
                                                         "expires_in": 3600}).encode())
            calls.append((method, url, (headers or {}).get("Authorization")))
            if url.startswith(google_cal.API) and method == "POST" and "/events" not in url:
                return HttpResponse(200, {}, json.dumps({"id": CHECK}).encode())
            if url.startswith(google_cal.CALENDAR_LIST):
                return HttpResponse(200, {}, json.dumps({"id": CHECK, "accessRole": "owner", "hidden": True,
                                                         "selected": False, "items": []}).encode())
            return HttpResponse(204 if method == "DELETE" else 404, {}, b"")
    clock = lambda: calendar_change.datetime(2026, 11, 11, 12, tzinfo=calendar_change.timezone.utc)  # noqa: E731
    client = google_cal.GoogleCalendar(Transport(), lambda: KEY, clock)
    assert client.make_calendar("Harness check", calendar_change.CHECK_CALENDAR_MARK) == ("ok", CHECK)
    assert client.calendar_entries()[0] == "ok"
    assert client.hide_calendar(CHECK)[0] == "ok"
    assert client.drop(CHECK, "x1", None).kind == "ok"                     # the cleanup's own delete
    assert client.look(CHECK, "x1") == ("gone", None)
    assert {g["scope"] for g in grants} == {google_cal.CHECK_SCOPE, google_cal.SCOPE}
    for g in grants:
        assert "sub" not in g and "subject" not in g                       # no impersonation of any user
        assert g["iss"] == json.loads(KEY)["client_email"]
    delete = [c for c in calls if c[0] == "DELETE"]
    assert len(delete) == 1 and CHECK.replace("@", "%40") in delete[0][1]

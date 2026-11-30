"""0.25.0, round 1 fixes: the check after every install runs by itself in the background (self_check.py).

Nothing is held after an update: no gate closes, no request waits, the no-card paths stay as he set them, and requests
an earlier version held come back on fresh cards. The check never writes to his calendars or the shared Family
calendar: on Family it makes a test calendar of its own (a separate collection on the Family account) and runs the
conformance item there; on Gmail, whose key can't make a calendar, it only reads. It runs on a worker thread with a
hard limit per call and per run, so a hanging server never stalls the main loop. Only a failure changes anything:
that calendar's changes come on cards, and Cain gets one line. All names and ids invented.
"""
import json
import pathlib
import threading
import time
from datetime import timedelta

import pytest

from harness import caldav, calendar_change, migrate, self_check
from test_plain_commands import Morning, at, ask, change, nothing_he_shouldnt_see, plain_prompt  # noqa: F401
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)

ROOT = pathlib.Path(__file__).resolve().parents[1]
TEST_PATH = "/1000001/calendars/harness-self-check/"
DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())

pytestmark = [pytest.mark.card_only, pytest.mark.self_check]


@pytest.fixture
def m(ledger, tmp_path, clock):
    got = Morning(ledger, tmp_path, clock)
    assert got.cc.self_check.wait(10)                   # the check its own first start ran, back
    got.c.tick()
    got.c.outbox.flush()
    # Then as on a Pi where no test calendar was made yet: each test starts from its own update.
    got.icloud.names.pop(TEST_PATH, None)
    for path in [x for x in got.icloud.events if x.startswith(TEST_PATH)]:
        del got.icloud.events[path]
    got.icloud.log.clear()
    got.cc.self_check = self_check.SelfCheck(ledger, got.cc)
    got.cc.self_check._swept = True
    return got


def relayed(m):
    return list(getattr(m.link, "relayed", []))


_BUILDS = iter(range(1, 10_000))


def update(m):
    out = migrate.install(m.ledger, m.cc, build=f"a-later-build-{next(_BUILDS)}")
    assert out and out["self_check"]
    return out


def run(m):
    """One tick starts the run on its thread; once it's back, the next tick reads what it left."""
    m.c.tick()
    assert m.cc.self_check.wait(10)
    m.c.tick()


def state(m, provider):
    return (self_check.record(m.ledger).get("providers") or {}).get(provider) or {}


def writes_to(m, prefix):
    return [(meth, path) for meth, path, _, _ in m.icloud.log if meth in ("PUT", "DELETE") and path.startswith(prefix)]


def tagged_left(m):
    return [p for p, (_, ics) in m.icloud.events.items() if p.startswith(TEST_PATH) and "X-HARNESS-SMOKE:" in ics]


# -- 1. nothing is held after an update -------------------------------------------------------------------------------

@pytest.mark.parametrize("on", [True, False])
def test_an_update_leaves_the_no_card_paths_as_he_set_them_and_closes_no_gate(m, on):
    calendar_change.set_fast_path(m.ledger, on, {"run": "an-earlier-run"}, by="424242")
    update(m)
    assert calendar_change.fast_path_on(m.ledger) is on
    assert calendar_change.closed_providers(m.ledger) == []
    run(m)
    assert calendar_change.fast_path_on(m.ledger) is on           # a pass changes nothing either
    assert calendar_change.fast_path(m.ledger)["by"] == "424242"


def test_a_request_right_after_an_update_gets_its_ordinary_card(m, plain_prompt):
    update(m)
    cards = len(m.link.cards)
    m.tells("add the dentist at 3 today", ask(DENTIST))
    m.c.outbox.flush()
    assert len(m.link.cards) == cards + 1
    card = m.link.cards[sorted(m.link.cards)[-1]]
    assert "Dentist" in card["text"] and "check after installing" not in card["text"]
    assert "Approve" in [c["label"] for r in card["rows"] for c in r["components"]]
    assert m.ledger.db.execute("SELECT COUNT(*) FROM meta WHERE key LIKE 'calendar_change_held:%'").fetchone()[0] == 0


def test_requests_an_earlier_version_held_come_back_on_fresh_cards(m, plain_prompt):
    m.tells("add the dentist at 3 today", ask(DENTIST))
    m.c.outbox.flush()
    pid = m.ledger.db.execute("SELECT id FROM proposals WHERE state='proposed' ORDER BY rowid DESC").fetchone()[0]
    with m.ledger.tx() as db:                                     # as 0.24.x left it: held for its gate
        m.ledger.set_meta(f"{calendar_change.HELD}{pid}", json.dumps(
            {"job": "j", "providers": ["gmail"], "at": (m.clock() - timedelta(hours=2)).isoformat()}), db)
    cards = len(m.link.cards)
    update(m)
    m.c.tick()
    m.c.outbox.flush()
    assert m.ledger.db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()[0] != "proposed"
    assert len(m.link.cards) == cards + 1
    assert m.ledger.get_meta(f"{calendar_change.HELD}{pid}") is None


def test_the_hold_and_its_queue_are_gone():
    cc = calendar_change.CalendarChange
    for name in ("held_by_gate", "note_held", "tell_held", "remind_held", "_held_why", "_removal_held"):
        assert not hasattr(cc, name), name
    for name in ("governs", "hold_quietly", "quiet_hold"):
        assert not hasattr(self_check, name) and not hasattr(self_check.SelfCheck, name), name
    assert "fast_path_before" not in (ROOT / "harness/app/harness/self_check.py").read_text()


# -- 2. never his calendars, only its own test calendar ---------------------------------------------------------------

def test_a_pass_writes_only_to_its_own_test_calendar_and_leaves_no_test_event(m):
    g = len(m.gmail.log)
    family = dict(m.icloud.family())
    update(m)
    run(m)
    assert state(m, "family") == {**state(m, "family"), "state": "passed", "mode": "conformance"}
    assert state(m, "gmail") == {**state(m, "gmail"), "state": "passed", "mode": "read-only"}
    assert m.icloud.names[TEST_PATH] == caldav.TEST_NAME           # made once, beside Family
    assert writes_to(m, TEST_PATH)                                 # its writes went there
    assert writes_to(m, FAMILY_PATH) == [] and m.icloud.family() == family   # and none to Family
    assert [x for x in m.gmail.log[g:] if x[0] in ("insert", "change", "drop")] == []
    puts = [b.decode() for meth, path, _, b in m.icloud.log if meth == "PUT" and path.startswith(TEST_PATH)]
    assert puts and all("BEGIN:VALARM" not in b and "X-HARNESS-SMOKE:sc-" in b for b in puts)
    assert tagged_left(m) == []
    assert relayed(m) == []
    assert self_check.report(m.ledger)[0] == "passed"


def test_the_test_calendar_is_made_once(m):
    update(m)
    run(m)
    update(m)
    run(m)
    assert [x for x in m.icloud.methods() if x == "MKCALENDAR"] == ["MKCALENDAR"]


def test_where_no_test_calendar_can_be_made_family_gets_read_only_probes(m):
    m.icloud.mkcalendar_status = 403
    update(m)
    run(m)
    assert state(m, "family")["state"] == "passed" and state(m, "family")["mode"] == "read-only"
    assert [x for x in m.icloud.log if x[0] in ("PUT", "DELETE")] == []
    assert self_check.report(m.ledger)[1].count("read-only probes only") == 2


def test_something_else_at_the_test_calendars_address_is_never_written(m):
    m.icloud.names[TEST_PATH] = "Someone's calendar"
    update(m)
    run(m)
    assert state(m, "family")["mode"] == "read-only"
    assert [x for x in m.icloud.log if x[0] in ("PUT", "DELETE", "MKCALENDAR")] == []


def test_a_startup_sweep_removes_test_events_an_earlier_run_left_by_their_run_id_only(m):
    update(m)
    run(m)
    old = TEST_PATH + "hm-left.ics"
    untagged = TEST_PATH + "hm-titled.ics"
    body = calendar_change.ics_edit.build("hm-left", "Smoke test: safety check", at(3), at(4), "", "",
                                          "America/New_York", m.clock())
    m.icloud.seed(old, body.replace("END:VEVENT", "X-HARNESS-SMOKE:sc-earlier-run\r\nEND:VEVENT", 1))
    m.icloud.seed(untagged, body.replace("hm-left", "hm-titled"))  # the same title, with no run id
    fresh = self_check.SelfCheck(m.ledger, m.cc)                    # as after a restart
    m.cc.self_check = fresh
    m.c.tick()
    assert fresh.wait(10)
    m.c.tick()
    assert old not in m.icloud.events
    assert untagged in m.icloud.events                              # never by title


# -- 3. only a failure changes behaviour ------------------------------------------------------------------------------

def test_a_server_that_takes_a_stale_write_sends_that_calendars_changes_to_cards_and_tells_cain_once(m):
    calendar_change.set_fast_path(m.ledger, True, {}, by="424242")
    m.icloud.ignore_if_match = (TEST_PATH,)
    update(m)
    run(m)
    st = state(m, "family")
    assert st["state"] == "failed" and st["step"] == "conformance" and "out of date" in st["why"]
    assert self_check.failed_providers(m.ledger) == ["family"]
    assert not m.cc.fast_path_ok({"changes": [{"calendar": "family"}]})
    assert m.cc.fast_path_ok({"changes": [{"calendar": "gmail"}]})        # the other calendar as before
    assert "family" in m.cc.unprotected_calendars({"changes": [{"calendar": "family", "op": "add"}]})
    lines = relayed(m)
    assert len(lines) == 1 and "Family" in lines[0] and "conformance item step" in lines[0]
    m.c.tick()
    m.c.tick()
    assert len(relayed(m)) == 1                                           # one line, not one a tick
    assert tagged_left(m) == []
    state_, line = self_check.report(m.ledger)
    assert state_ == "failed" and "Family failed at the conformance step" in line


def test_a_pass_changes_nothing_and_says_nothing(m):
    before = {k: m.ledger.get_meta(k) for k in (calendar_change.FAST_PATH, calendar_change.CARD_GATE)}
    cards = len(m.link.cards)
    update(m)
    run(m)
    assert {k: m.ledger.get_meta(k) for k in before} == before
    assert len(m.link.cards) == cards and relayed(m) == []


def test_an_update_during_a_run_throws_that_run_away(m):
    m.icloud.hang, m.icloud.hang_under = threading.Event(), TEST_PATH
    update(m)
    m.c.tick()                                                     # the run waits on the server
    second = update(m)
    m.icloud.hang.set()
    assert m.cc.self_check.wait(10)
    m.c.tick()
    rec = self_check.record(m.ledger)
    assert rec["id"] == second["self_check"]
    assert state(m, "family")["state"] == "pending" and not state(m, "family").get("step")   # not from the old run


def test_a_restart_starts_the_run_over(m):
    m.icloud.hang, m.icloud.hang_under = threading.Event(), TEST_PATH
    update(m)
    m.c.tick()
    old = m.cc.self_check
    m.cc.self_check = self_check.SelfCheck(m.ledger, m.cc)          # a new process: the old run is gone
    m.icloud.hang.set()
    assert old.wait(10)
    run(m)
    assert state(m, "family")["state"] == "passed"


# -- 4. background, with hard limits ------------------------------------------------------------------------------------

def test_a_hanging_server_leaves_the_main_loop_serving_requests(m, monkeypatch, plain_prompt):
    monkeypatch.setattr(self_check, "RUN_S", 0.3)
    monkeypatch.setattr(self_check, "CALL_S", 0.2)
    m.icloud.hang, m.icloud.hang_under = threading.Event(), TEST_PATH
    try:
        update(m)
        t0 = time.monotonic()
        m.c.tick()                                                 # starts the run; the server never answers
        cards = len(m.link.cards)
        m.tells("add the dentist at 3 today", ask(DENTIST))
        m.c.outbox.flush()
        assert time.monotonic() - t0 < 2
        assert len(m.link.cards) == cards + 1                      # his request was served meanwhile
        time.sleep(0.6)
        m.c.tick()                                                 # past the run's end: thrown away, not waited on
        assert time.monotonic() - t0 < 3
        st = state(m, "family")
        assert st["state"] == "pending" and st["tries"] == 1 and st["next"]
        assert self_check.report(m.ledger)[0] == "pending"
    finally:
        m.icloud.hang.set()


def test_every_call_is_bounded(m):
    seen = []
    real = m.icloud.request

    def request(method, url, **kw):
        seen.append(kw.get("timeout"))
        return real(method, url, **kw)
    m.icloud.request = request
    update(m)
    run(m)
    assert seen and all(t is not None and t <= self_check.CALL_S for t in seen)


# -- 5. "not set up" is no configuration at all ------------------------------------------------------------------------

def test_a_configured_calendar_that_errors_is_retried_never_skipped_or_passed(m):
    m.icloud.down = True
    update(m)
    run(m)
    st = state(m, "family")
    assert st["state"] == "pending" and st["tries"] == 1
    state_, line = self_check.report(m.ledger)
    assert state_ == "pending" and "next try at" in line and "Family" in line
    m.c.tick()
    assert m.cc.self_check._run is None                            # not due yet
    m.icloud.down = False
    m.clock.t += timedelta(seconds=self_check.RETRY_S[0] + 1)
    run(m)
    assert state(m, "family")["state"] == "passed"


def test_a_calendar_with_no_configuration_is_not_set_up(m):
    m.client.credentials = lambda: ("", "", "")          # nothing on the Harness page for Family
    update(m)
    run(m)
    assert state(m, "family")["state"] == "not set up"
    assert self_check.report(m.ledger)[0] == "passed"


def test_a_half_configured_calendar_is_retried(m):
    real = m.client.credentials
    m.client.credentials = lambda: (real()[0], "", real()[2])
    update(m)
    run(m)
    assert state(m, "family")["state"] == "pending" and state(m, "family")["step"] == "settings"


# -- 6. the install report ----------------------------------------------------------------------------------------------

def test_the_install_report_has_three_states(m, caplog):
    caplog.set_level("INFO", logger="harness.self_check")
    m.icloud.down = True
    update(m)
    run(m)
    assert "check after install" in caplog.text and "pending, not a pass" in caplog.text
    m.icloud.down = False
    m.clock.t += timedelta(minutes=2)
    run(m)
    assert self_check.report(m.ledger)[1].startswith(f"check after install {calendar_change.app_version()}: passed")


def test_while_stopped_nothing_runs(m):
    update(m)
    m.cc.self_check.tend(paused=True)
    assert m.cc.self_check._run is None and state(m, "family")["state"] == "pending"


# -- 7. the docs and Cain's rules -----------------------------------------------------------------------------------------

def test_the_docs_and_cains_rules_say_nothing_is_held_after_an_update():
    docs = (ROOT / "harness" / "DOCS.md").read_text()
    rules = (ROOT / "cain" / "rootfs" / "opt" / "cain" / "CLAUDE.md").read_text()
    releasing = (ROOT / "RELEASING.md").read_text()
    assert "Nothing is held after an update" in rules
    for gone in ("fastpath smoke-start`", "fastpath smoke-step <run id>", "he has tapped Turn on", "held for now",
                 "Open cards without the check", "the no-card paths off, the gate set", "Smoke test: ..."):
        assert gone not in rules, gone
    assert "test calendar" in docs and "Nothing is held after an update" in docs
    assert "passed" in releasing and "pending" in releasing and "check after install" in releasing

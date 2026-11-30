"""0.25.0: the check after every install runs by itself (self_check.py).

After an update the specialist runs the whole post-install check on each calendar with no card and no tap, on its
own throwaway test events: an add, a move and its undo, a move of an event changed after its version was read
(nothing sent), a removal, a move of one day of a repeating event, two days of one taken off, and the conformance
item, each read back; then every test event is taken off and read back gone. A full pass opens that calendar's gate
by itself and, once every calendar passed, puts the no-card paths back as they were before the update. A failure
keeps the calendar held and sends exactly one line to Cain; he sees nothing. A calendar that doesn't answer is
tried again, never counted as a pass. All names and ids invented.
"""
import pathlib
from datetime import timedelta

import pytest

from harness import calendar_change, migrate, self_check
from test_plain_commands import Morning, at, ask, change, nothing_he_shouldnt_see, plain_prompt  # noqa: F401
from fake_caldav import no_network  # noqa: F401  (autouse)

ROOT = pathlib.Path(__file__).resolve().parents[1]
DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())

pytestmark = [pytest.mark.card_only, pytest.mark.install_gate, pytest.mark.self_check]


@pytest.fixture
def m(ledger, tmp_path, clock):
    got = Morning(ledger, tmp_path, clock)
    got.c.outbox.flush()
    return got


def relayed(m):
    return list(getattr(m.link, "relayed", []))


def test_events_left(m):
    """Every test event still on either calendar: Gmail events (or days) carrying the check's tag and not taken
    off, and Family events carrying it."""
    gmail = [i for i, e in m.gmail.events.items() if e.get("status") != "cancelled"
             and calendar_change.SMOKE_PROP in ((e.get("extendedProperties") or {}).get("private") or {})]
    family = [p for p, (_, ics) in m.icloud.events.items() if "X-HARNESS-SMOKE" in ics]
    return gmail + family


test_events_left.__test__ = False


def ticks(m, n=2):
    for _ in range(n):
        m.c.tick()


def update(m):
    """A later build installed over this one: the gate closes on both calendars and the check is recorded."""
    out = migrate.install(m.ledger, m.cc, build=f"a-later-build-{len(relayed(m))}-{m.clock.t.timestamp()}")
    assert out and out["self_check"]
    assert calendar_change.closed_providers(m.ledger) == ["gmail", "family"]
    return out


def state(m, provider):
    return (self_check.record(m.ledger).get("calendars") or {}).get(provider) or {}


# -- a pass ------------------------------------------------------------------------------------------------------

def test_a_pass_opens_the_gate_with_no_card_and_restores_the_earlier_no_card_paths(m):
    calendar_change.set_fast_path(m.ledger, True, {"run": "an-earlier-run"}, by="424242")
    cards = len(m.link.cards)
    update(m)
    assert not calendar_change.fast_path_on(m.ledger)          # off while the check runs
    m.c.tick()                                                 # one calendar a tick
    assert calendar_change.closed_providers(m.ledger) == ["family"]
    m.c.tick()
    m.c.outbox.flush()
    assert calendar_change.closed_providers(m.ledger) == []
    assert state(m, "gmail")["state"] == "passed" and state(m, "family")["state"] == "passed"
    assert calendar_change.fast_path_on(m.ledger)              # back as it was before the update
    assert calendar_change.fast_path(m.ledger)["by"] == "self_check"
    assert calendar_change.fast_path(m.ledger)["smoke"] == {"run": "an-earlier-run"}
    assert calendar_change.conformance_of(m.ledger, "gmail") == "enforced"
    assert calendar_change.conformance_of(m.ledger, "family") == "enforced"
    assert len(m.link.cards) == cards                          # no card, no message for the check
    assert relayed(m) == []                                    # and nothing for Cain on a pass
    assert not self_check.governs(m.ledger)
    assert test_events_left(m) == []
    assert self_check.SelfCheck(m.ledger, m.cc)._left() == []


def test_paths_that_were_off_before_the_update_stay_off_after_a_pass(m):
    calendar_change.set_fast_path(m.ledger, False, "", by="424242")
    update(m)
    ticks(m)
    assert calendar_change.closed_providers(m.ledger) == []
    assert not calendar_change.fast_path_on(m.ledger)


def test_each_step_writes_with_the_version_just_read_and_only_to_its_own_test_events(m):
    his_gmail = {i for i, e in m.gmail.events.items()
                 if calendar_change.SMOKE_PROP not in ((e.get("extendedProperties") or {}).get("private") or {})}
    his_family = set(m.icloud.events)
    g, f = len(m.gmail.log), len(m.icloud.log)
    update(m)
    ticks(m)
    writes = [x for x in m.gmail.log[g:] if x[0] in ("change", "drop")]
    assert writes and all(x[1].split("_")[0] not in his_gmail for x in writes)    # never one of his events
    sent = [(meth, path, h) for meth, path, h, _ in m.icloud.log[f:] if meth in ("PUT", "DELETE")]
    assert sent and all(path not in his_family for _, path, _ in sent)
    assert any(h.get("If-Match") for meth, _, h in sent if meth == "DELETE")   # removals carry the version
    assert test_events_left(m) == []


def test_a_request_held_while_the_check_runs_has_no_card_and_comes_back_on_a_fresh_card_after_it_passes(m):
    down = {"on": True}
    real = m.gmail.events_between
    m.gmail.events_between = lambda *a, **k: None if down["on"] else real(*a, **k)
    update(m)
    m.c.tick()
    assert state(m, "gmail")["state"] == "waiting"
    cards = len(m.link.cards)
    out = m.tells("add the dentist at 3 today", ask(DENTIST))
    assert out["status"] == "held"
    m.c.outbox.flush()
    assert len(m.link.cards) == cards                          # no card about the check
    down["on"] = False
    m.clock.t += timedelta(minutes=2)
    m.c.tick()
    m.c.outbox.flush()
    assert calendar_change.closed_providers(m.ledger) == []
    fresh = [m.link.cards[c] for c in sorted(m.link.cards)[cards:]]
    assert len(fresh) == 1 and "Dentist" in fresh[0]["text"]
    assert "Approve" in [c["label"] for r in fresh[0]["rows"] for c in r["components"]]
    assert relayed(m) == []


def test_a_calendar_that_isnt_set_up_is_skipped_and_doesnt_keep_the_paths_off(m):
    calendar_change.set_fast_path(m.ledger, True, {"run": "an-earlier-run"}, by="424242")
    update(m)
    m.client.configured = lambda: False                          # no Family sign-in on the Harness page
    ticks(m)
    assert state(m, "gmail")["state"] == "passed" and state(m, "family")["state"] == "skipped"
    assert calendar_change.closed_providers(m.ledger) == ["family"]   # nothing can be written there anyway
    assert calendar_change.fast_path_on(m.ledger)
    assert relayed(m) == []


# -- a failure ---------------------------------------------------------------------------------------------------

def _moves_ignored(m):
    """Gmail says yes to a move of the check's test event and changes nothing."""
    real = m.gmail.change

    def change_(address, uid, fields, etag):
        if "start" in fields and uid.startswith("cm") and uid not in ("cm",):
            from harness import caldav
            return caldav.Outcome("ok")
        return real(address, uid, fields, etag)
    m.gmail.change = change_


def test_a_failure_keeps_the_calendar_held_and_sends_exactly_one_line_to_cain_and_nothing_to_him(m):
    _moves_ignored(m)
    cards = len(m.link.cards)
    update(m)
    for _ in range(4):
        m.c.tick()
        m.clock.t += timedelta(minutes=20)
    m.c.outbox.flush()
    assert calendar_change.closed_providers(m.ledger) == ["gmail"]          # Family passed and opened
    assert state(m, "gmail")["state"] == "failed" and state(m, "gmail")["step"] == "move"
    lines = relayed(m)
    assert len(lines) == 1
    assert "failed on Gmail, at the move step" in lines[0] and "Nothing went to Dane" in lines[0]
    assert len(m.link.cards) == cards                          # he sees nothing of it
    assert not calendar_change.fast_path_on(m.ledger)
    assert test_events_left(m) == []                           # its test events were taken off


def test_his_request_for_a_calendar_whose_check_failed_gets_cain_one_plain_line(m):
    _moves_ignored(m)
    update(m)
    m.c.tick()
    cards = len(m.link.cards)
    out = m.tells("add the dentist at 3 today", ask(DENTIST))
    assert out["status"] == "held"
    m.c.tick()
    m.c.outbox.flush()
    assert len(m.link.cards) == cards
    lines = relayed(m)
    assert len(lines) == 2 and "can't be done for now" in lines[1] and "one plain line" in lines[1]


# -- no answer -----------------------------------------------------------------------------------------------------

def test_a_calendar_that_does_not_answer_is_retried_and_never_counted_as_a_pass(m):
    down = {"on": True}
    real = m.gmail.events_between
    m.gmail.events_between = lambda *a, **k: None if down["on"] else real(*a, **k)
    update(m)
    ticks(m)
    assert state(m, "gmail")["state"] == "waiting" and state(m, "gmail")["tries"] == 1
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    assert state(m, "family")["state"] == "passed"
    m.clock.t += timedelta(seconds=30)
    m.c.tick()
    assert state(m, "gmail")["tries"] == 1                     # not due yet
    m.clock.t += timedelta(seconds=31)
    m.c.tick()
    assert state(m, "gmail")["tries"] == 2                     # tried again by itself
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    assert self_check.governs(m.ledger) and relayed(m) == []
    down["on"] = False
    m.clock.t += timedelta(minutes=3)
    m.c.tick()
    assert state(m, "gmail")["state"] == "passed"
    assert calendar_change.closed_providers(m.ledger) == []
    assert relayed(m) == []


def test_a_calendar_silent_for_hours_gets_cain_one_line_and_the_check_keeps_trying(m):
    m.gmail.events_between = lambda *a, **k: None
    cards = len(m.link.cards)
    update(m)
    for _ in range(10):
        m.c.tick()
        m.clock.t += timedelta(hours=1)
    m.c.tick()
    m.c.outbox.flush()
    lines = relayed(m)
    assert len(lines) == 1 and "no answer from Gmail" in lines[0] and "keeps trying" in lines[0]
    assert state(m, "gmail")["state"] == "waiting"
    assert len(m.link.cards) == cards


def test_a_test_event_left_when_the_calendar_stops_answering_mid_check_is_taken_off_later(m):
    real = m.gmail.drop
    gone = {"on": True}

    def drop(address, uid, etag):
        if gone["on"]:
            from harness import caldav
            return caldav.Outcome("unknown")
        return real(address, uid, etag)
    m.gmail.drop = drop
    update(m)
    m.c.tick()
    assert state(m, "gmail")["state"] == "waiting"
    assert test_events_left(m)
    gone["on"] = False
    for _ in range(3):
        m.clock.t += timedelta(minutes=15)
        m.c.tick()
    assert state(m, "gmail")["state"] == "passed"
    assert test_events_left(m) == []


# -- the docs say it ------------------------------------------------------------------------------------------------

def test_the_docs_and_cains_rules_describe_the_self_run_check():
    docs = (ROOT / "harness" / "DOCS.md").read_text()
    rules = (ROOT / "cain" / "rootfs" / "opt" / "cain" / "CLAUDE.md").read_text()
    releasing = (ROOT / "RELEASING.md").read_text()
    for words in ("runs it by itself", "no card and no tap", "check after install"):
        assert words in docs, words
    calendars = rules[rules.index("## Calendars"):]
    calendars = calendars[:calendars.index("\n## ", 5)]
    assert "runs the check after installing by itself" in calendars and "Never run smoke-start or smoke-step after an update" in calendars
    assert "check after install" in releasing

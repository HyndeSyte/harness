"""Harness 0.25.0, pull request 143 round 2: the seven review points.

1. A change approved before the update and offered again: every part of a split, each with its approval link, is made
   in one transaction with the supersede, or none is; one that can't be shown is refused once, superseded in that
   same transaction and never retried.
2. The check's probe event calls go on the calendar.app.created token.
3. One binding per try (key, account, his calendar, endpoint), its stamp read from it.
4. Every probe and cleanup send rechecks the try's deadline right before it goes, under a hard limit.
5. No silent stall: a stuck worker's due tries are spent as failed; a move after a pass with no tries left is told.
6. The texts, pinned.
7. A missing account is logged (rate-limited) and named; a full passing try goes through _TryClient.
All names and ids invented.
"""
import json
import logging
from datetime import datetime, timedelta, timezone

import pytest

from harness import calendar_change, google_cal, net, runner
from harness.net import HttpResponse
from test_calendar_change import OWNER_CAL
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask, change, at,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round4 import DENTIST
from test_handover_round5 import seed_haircut
from test_reopen_after_update import _approved_before, closed_told, run_check
from test_reopen_disposable import CHECK, _Stall, _Transport, _made, _mine, _next_try
from fake_caldav import no_network  # noqa: F401  (autouse)

CC = calendar_change.CalendarChange
OPTICIAN = change("gmail", "add", "Optician", dates="", start=at(17).isoformat(), end=at(18).isoformat())
TOO_LONG = "longer than Discord shows in one message"


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _state(m, pid):
    return m.ledger.db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()[0]


def _links(m):
    return [json.loads(v) for k, v in m.ledger.db.execute("SELECT key, value FROM meta").fetchall()
            if k.startswith(calendar_change.APPROVED_BEFORE)]


def _two_asks(m, pid):
    """The approved proposal holds two different asks (two cards when it can't be shown on one)."""
    params = json.loads(m.ledger.db.execute("SELECT params_json FROM proposals WHERE id=?", (pid,)).fetchone()[0])
    params["changes"] = [params["changes"][0], OPTICIAN]
    with m.ledger.tx() as db:
        db.execute("UPDATE proposals SET params_json=? WHERE id=?", (json.dumps(params), pid))


def _one_card_too_long(monkeypatch, always=False):
    """A card holding both asks is over Discord's limit (or, `always`, any card for this request)."""
    real = runner.Runner._offer_card

    def offer_card(self, job, d, params, *a, **k):
        if always or len(params.get("changes") or []) > 1:
            raise runner._CardTooLong()
        return real(self, job, d, params, *a, **k)
    monkeypatch.setattr(runner.Runner, "_offer_card", offer_card)


# -- 1. the replay of an approval from before the update ---------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_split_replay_with_a_failing_later_part_keeps_nothing_and_the_next_tick_makes_every_part(m, monkeypatch):
    pid = _approved_before(m, monkeypatch, "add the dentist at 3 today", DENTIST)
    _two_asks(m, pid)
    _one_card_too_long(monkeypatch)
    real, cards = m.ledger.enqueue, []

    def enqueue(*a, **k):
        if k.get("kind") == "card":
            cards.append(1)
            if len(cards) == 2:
                raise OSError("power cut")                         # the second part's card, in the one transaction
        return real(*a, **k)
    monkeypatch.setattr(m.ledger, "enqueue", enqueue)
    p = m.ledger.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()
    with pytest.raises(OSError):
        m.cc.back_on_card_approved_before(p)
    # Nothing of it is kept: the first part's card, its link and the supersede went with the second's failure.
    assert _state(m, pid) == "approved" and _links(m) == []
    assert m.ledger.get_meta(f"{calendar_change.REOFFERED}{pid}") is None
    assert not m.ledger.db.execute("SELECT 1 FROM proposals WHERE state='proposed'").fetchone()
    again = m.ledger.db.execute("SELECT state FROM jobs WHERE kind IN ('message_again','message_part')").fetchall()
    assert [s for (s,) in again] == ["cancelled"]                  # the request it made, taken back; no part kept
    assert not m.ledger.db.execute("SELECT 1 FROM outbox WHERE kind='card' AND text LIKE '%Optician%'").fetchone()
    # Tried again (as the next tick does), it is done whole: both parts on cards, each linked to his approval,
    # superseded with them.
    assert m.cc.back_on_card_approved_before(p) is True
    assert _state(m, pid) == "superseded" and m.ledger.get_meta(f"{calendar_change.REOFFERED}{pid}")
    links = _links(m)
    assert len(links) == 2 and {x["pid"] for x in links} == {pid}
    assert m.ledger.db.execute("SELECT COUNT(*) FROM proposals WHERE state='proposed'").fetchone()[0] == 2


@pytest.mark.card_only
@pytest.mark.install_gate
def test_an_over_limit_replay_is_refused_once_superseded_with_it_and_never_retried(m, monkeypatch):
    pid = _approved_before(m, monkeypatch, "add the dentist at 3 today", DENTIST)
    _one_card_too_long(monkeypatch, always=True)
    jobs = "SELECT COUNT(*) FROM jobs WHERE kind='message_again'"
    m.c.tick()
    m.c.outbox.flush()
    refused = [t for t in m.seen() if TOO_LONG in t]
    assert len(refused) == 1 and refused[0].startswith("Nothing changed:")
    assert _state(m, pid) == "superseded" and m.ledger.get_meta(f"{calendar_change.REOFFERED}{pid}")
    assert m.ledger.db.execute(jobs).fetchone()[0] == 1
    for _ in range(2):                                             # later ticks: nothing new, nothing said again
        m.clock.t += timedelta(minutes=1)
        m.c.tick()
        m.c.outbox.flush()
    assert len([t for t in m.seen() if TOO_LONG in t]) == 1 and m.ledger.db.execute(jobs).fetchone()[0] == 1


# -- 2 to 4. the try's own client --------------------------------------------------------------------------------------

def _try_client(t, until=None, clock=None):
    from test_family_gmail import KEY
    clock = clock or (lambda: datetime(2026, 11, 11, 12, tzinfo=timezone.utc))
    parent = google_cal.GoogleCalendar(t, lambda: KEY, clock)
    parent.mine = lambda: OWNER_CAL
    return parent, parent.for_one_try(until=until)


def test_every_call_of_a_try_goes_on_the_app_created_token():
    t = _Transport(_made())
    parent, one = _try_client(t)
    assert one.make_calendar("Harness check", "") == ("ok", CHECK)
    one.insert(CHECK, {"id": "hc0123456789abcdef", "summary": "x"})
    one.look(CHECK, "hc0123456789abcdef")
    one.change(CHECK, "hc0123456789abcdef", {"description": "x"}, '"1"')
    one.drop(CHECK, "hc0123456789abcdef", '"2"')
    assert one.delete_calendar(CHECK) == "ok"
    assert t.grants == [google_cal.APP_SCOPE]                      # Google itself refuses it any other calendar
    assert len({auth for _, _, auth, _ in t.calls}) == 1
    parent.look(GMAIL, "cm0123456789abcdef")                       # his own changes keep the events-only token
    assert t.grants == [google_cal.APP_SCOPE, google_cal.SCOPE]


def test_one_binding_per_try_its_urls_and_stamp_built_from_it():
    from test_family_gmail import KEY
    t = _Transport(_made())
    parent, _ = _try_client(t)
    parent.api = "https://calendar.example.test/v3/calendars"
    one = parent.for_one_try()
    bound = one.stamp()
    assert set(bound) == {"api", "key", "account", "calendar"} and bound == parent.stamp()
    assert bound["account"] == json.loads(KEY)["client_email"] and bound["calendar"] == OWNER_CAL
    assert KEY not in json.dumps(bound) and len(bound["key"]) == 16
    parent.api, parent.mine = google_cal.API, (lambda: "someone@example.com")
    assert one.stamp() == bound and parent.stamp() != bound        # the fresh binding differs: compared before Gmail opens
    t.answer = lambda method, url: HttpResponse(200, {}, json.dumps({"id": CHECK, "summary": "s"}).encode()) \
        if method == "POST" and url.endswith("/calendars") else HttpResponse(204, {}, b"")
    one.make_calendar("s", "")
    one.look(CHECK, "hc0123456789abcdef")
    one.delete_calendar(CHECK)
    assert t.calls and all(url.startswith("https://calendar.example.test/v3/calendars") for _, url, _, _ in t.calls)


def test_every_send_of_a_try_rechecks_its_deadline_and_has_a_hard_limit():
    now = {"t": datetime(2026, 11, 11, 12, tzinfo=timezone.utc)}
    left = []

    class Timed(_Transport):
        def request(self, method, url, **kw):
            left.append(net.remaining())
            return super().request(method, url, **kw)
    t = Timed(_made())
    _, one = _try_client(t, until=now["t"] + timedelta(seconds=5), clock=lambda: now["t"])
    assert one.make_calendar("Harness check", "") == ("ok", CHECK)
    assert left and all(x is not None and 0 < x <= 5 for x in left)   # bounded by the try's deadline, answered or not
    _, longer = _try_client(t, until=now["t"] + timedelta(minutes=10), clock=lambda: now["t"])
    left.clear()
    longer.look(CHECK, "hc0123456789abcdef")
    assert left and all(0 < x <= google_cal.TIMEOUT_S for x in left)   # never longer than the one-call limit
    sent = len(t.calls) + len(t.grants)
    now["t"] += timedelta(seconds=5)                               # the deadline passes between calls
    assert one.look(CHECK, "hc0123456789abcdef")[0] == "unknown"
    assert one.delete_calendar(CHECK) == "unknown"                 # the cleanup too: nothing goes
    _, late = _try_client(t, until=now["t"], clock=lambda: now["t"])
    assert late.make_calendar("Harness check", "") == ("unknown", "")
    assert len(t.calls) + len(t.grants) == sent                    # nothing at all was sent after it


# -- 5. no silent stall ------------------------------------------------------------------------------------------------

def _fail_twice_then_pass(m, monkeypatch):
    real, n = CC._conform_gmail, {"n": 0}

    def conform(self, *a, **k):
        n["n"] += 1
        if n["n"] <= 2:
            raise ValueError("no answer")
        return real(self, *a, **k)
    monkeypatch.setattr(CC, "_conform_gmail", conform)
    assert run_check(m, monkeypatch) == [] and _next_try(m) == []
    assert _next_try(m) == ["gmail"] and _mine(m)["tries"] == calendar_change.SELF_CHECK_TRIES


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_move_after_a_pass_on_the_last_try_is_told_once_with_what_reopens_it(m, monkeypatch):
    _fail_twice_then_pass(m, monkeypatch)
    monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")
    m.c.tick()
    assert "gmail" in calendar_change.closed_providers(m.ledger) and _mine(m)["kind"] == "moved"
    m.c.outbox.flush()
    told = [x for x in m.seen() if x.startswith("Gmail is closed again.")]
    assert len(told) == 1 and "ask Cain to open Gmail cards without the check" in told[0]
    for _ in range(3):
        m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
        m.c.tick()
    m.c.outbox.flush()
    assert len([x for x in m.seen() if x.startswith("Gmail is closed again.")]) == 1
    assert _mine(m)["tries"] == calendar_change.SELF_CHECK_TRIES and _mine(m)["moved_told"]


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_move_after_a_pass_with_tries_left_is_checked_again_and_not_told(m, monkeypatch):
    assert run_check(m, monkeypatch) == ["gmail"]
    monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")
    m.c.tick()
    m.c.outbox.flush()
    assert not [x for x in m.seen() if x.startswith("Gmail is closed again.")]
    assert _mine(m)["tries"] == 2                                  # the check ran again for the new one


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_stuck_worker_spends_each_due_try_and_the_last_brings_the_message(m, monkeypatch):
    stall = _Stall(m, monkeypatch, where="make_calendar")
    try:
        assert run_check(m, monkeypatch) == []
        m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_DEADLINE_S)
        assert m.cc.self_check() == [] and _mine(m)["ended"]       # failed by the loop; its worker still hangs
        assert _next_try(m) == [] and _mine(m)["tries"] == 2 and not closed_told(m, "Gmail")
        assert _next_try(m) == [] and _mine(m)["tries"] == 3
        assert len(closed_told(m, "Gmail")) == 1 and len(stall.threads) == 1
    finally:
        stall.release()


# -- 6. the texts ------------------------------------------------------------------------------------------------------

STILL_HELD = ("Your Gmail changes stay held, with no Approve. To let them through, ask Cain to open Gmail cards "
              "without the check; that's kept in the log.")


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_texts_say_changes_stay_held_and_name_only_what_he_can_do(m, monkeypatch):
    def broken(*a, **k):
        raise ValueError("no answer")
    monkeypatch.setattr(CC, "_conform_gmail", broken)
    real_account = m.gmail.account
    monkeypatch.setattr(m.gmail, "account", lambda: "")
    assert run_check(m, monkeypatch) == []
    assert m.cc._held_why("gmail") == (
        "Harness's own check of Gmail can't start: Harness can't read its Google account (the Google key in its "
        "options), so your Gmail changes stay held",
        "that set right in Harness's options; the check then runs by itself")
    monkeypatch.setattr(m.gmail, "account", real_account)
    assert m.cc.self_check() == []
    assert m.cc._held_why("gmail") == (
        "Harness's own check of Gmail after installing hasn't passed yet, so your Gmail changes stay held",
        "nothing from you: Harness checks again by itself, up to 3 times; each held request then comes back on a "
        "fresh card for your tap")
    _next_try(m)
    _next_try(m)
    assert closed_told(m, "Gmail") == [
        "Gmail stays closed after the update. Harness checked Gmail by itself 3 times, and the check couldn't finish. "
        "Nothing of yours was written or changed. " + STILL_HELD]
    assert m.cc._held_why("gmail") == (
        "Harness's own check of Gmail after installing didn't pass, so your Gmail changes stay held",
        "you asking Cain to open Gmail cards without the check, which is kept in the log")
    with m.ledger.tx() as db:
        assert m.cc._tell_moved_closed(db)
    m.c.outbox.flush()
    assert [x for x in m.seen() if x.startswith("Gmail is closed again.")] == [
        "Gmail is closed again. Harness's Google account or your Gmail calendar changed since its own check passed, "
        "and that check has no tries left for this update. Nothing of yours was written or changed. " + STILL_HELD]
    assert not [lab for lab in m.labels() if lab.startswith("Open")]          # no button any of them names


# -- 7. a missing account; a full passing try through _TryClient -------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_missing_account_is_logged_at_most_hourly_and_named_in_the_held_reason(m, monkeypatch, caplog):
    monkeypatch.setattr(m.gmail, "account", lambda: "")
    caplog.set_level(logging.WARNING, logger="harness.calendar_change")

    def logged():
        return [r for r in caplog.records if "check after installing waits" in r.getMessage()]
    assert run_check(m, monkeypatch) == []
    for _ in range(5):
        m.clock.t += timedelta(minutes=10)
        assert m.cc.self_check() == []
    assert len(logged()) == 1 and "Google account" in logged()[0].getMessage()
    m.clock.t += timedelta(minutes=15)
    m.cc.self_check()
    assert len(logged()) == 2
    assert "Harness can't read its Google account" in m.cc._held_why("gmail")[0]
    assert not (calendar_change.card_gate(m.ledger).get("self_check") or {}).get("gmail")   # no try was spent


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_full_passing_try_runs_through_the_try_client(m, monkeypatch):
    seed_haircut(m)
    through = []
    for name in ("make_calendar", "delete_calendar", "look", "insert", "change", "drop"):
        real = getattr(calendar_change._TryClient, name)
        monkeypatch.setattr(calendar_change._TryClient, name,
                            lambda self, *a, _r=real, _n=name, **k: through.append((_n, a[:1])) or _r(self, *a, **k))
    direct = []
    for name in ("look", "insert", "change", "drop"):
        real = getattr(m.gmail, name)
        monkeypatch.setattr(m.gmail, name, lambda *a, _r=real, _n=name, **k: direct.append((_n, a[0])) or _r(*a, **k))
    assert run_check(m, monkeypatch) == ["gmail"] and _mine(m)["kind"] == "passed"
    made = [n for n, _ in through].count("make_calendar")
    assert made == 1 and [n for n, _ in through].count("delete_calendar") == 1
    calls = [(n, a) for n, a in through if n not in ("make_calendar", "delete_calendar")]
    assert {"look", "insert", "change", "drop"} <= {n for n, _ in calls}
    ident = next(iter(m.gmail.made))
    assert all(a == (ident,) for _, a in calls)                    # every event call named the try's own calendar
    assert len(direct) == len(calls)                               # and none reached Google but through it
    assert ident not in m.gmail.calendars                          # deleted whole

"""Harness 0.25.0, review round 4 of the check after installing (pull request 126).

1. While Gmail is open on its check, the one Gmail writer never sends an edit or removal without If-Match: a read that
   gives a weak version or none sends nothing, and the change comes back on one card. His Open without protection is
   the one path that still sends without it.
2. The check writes only on its own secondary calendar ("Harness check"), made once under Harness's Google account,
   hidden and unselected in that account's calendar list, never shared. One it can't make or read fails closed.
3. Its test series is bounded: COUNT=3, every day inside January 2001.
4. Its cleanup is durable: a run stays pending until every test event reads gone, a failed delete is retried every
   tick with backoff and at every start, and a cleanup that isn't done keeps Gmail closed.
5. The docs say what's left: probe events live on the hidden check calendar, and live Google is unverified.
All names and ids invented.
"""
import json
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from harness import calendar_change, google_cal
from harness.net import HttpResponse
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import HAIRCUT, MOVE_HAIRCUT, haircut_at, seed_haircut
from test_handover_round9 import labels_of
from test_reopen_after_update import SELF_CHECK, _approved_before, _kept_receipts, _writes, closed_told, run_check
from fake_caldav import no_network  # noqa: F401  (autouse)

CC = calendar_change.CalendarChange


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _check_cal(m):
    return json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR) or "{}").get("id", "")


def _test_events(m):
    return [e for e in m.gmail.events.values()
            if (e.get("extendedProperties") or {}).get("private", {}).get(calendar_change.SMOKE_PROP, "")
            .startswith("install-") and e.get("status") != "cancelled"]


def _new_approve_cards(m, before):
    return [c for cid, c in m.link.cards.items() if cid not in before and "Approve" in labels_of(c)]


def _haircut_sent(sent):
    return [x for x in sent if x[1] == HAIRCUT or str(x[1]).startswith(HAIRCUT + "_")]


def _loosen_haircut(m, how):
    m.gmail.events[HAIRCUT]["etag"] = 'W/"h"' if how == "weak" else ""


# -- 1. never written without If-Match while Gmail is open on its check -----------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["weak", "missing"])
def test_after_a_pass_a_real_move_whose_target_reads_a_loose_version_writes_nothing_and_comes_back_on_one_card(
        m, monkeypatch, how):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"] and m.cc.gmail_check_passed()
    _loosen_haircut(m, how)
    sent = _writes(m, monkeypatch)
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    before = set(m.link.cards)
    m.tap("Approve")
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert _haircut_sent(sent) == [] and haircut_at(m) == "10:00"          # nothing sent at all
    back = _new_approve_cards(m, before)
    assert len(back) == 1 and "Move Haircut to 10:30" in back[0]["text"]   # back on one card for his tap
    assert any("loose version" in t and "nothing was sent without its safety check" in t for t in m.seen())
    # Approving that card again still sends nothing: Gmail stays protected at every write.
    before = set(m.link.cards)
    m.tap("Approve")
    m.cc.join_abandoned()
    assert _haircut_sent(sent) == [] and haircut_at(m) == "10:00"
    assert len(_new_approve_cards(m, before)) <= 1


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["weak", "missing"])
def test_after_a_pass_a_pre_update_replay_whose_target_reads_a_loose_version_writes_nothing_and_comes_back_on_one_card(
        m, monkeypatch, how):
    seed_haircut(m)
    _loosen_haircut(m, how)                       # the same version at his approval and after the update
    pid = _approved_before(m, monkeypatch, "haircut moved to 10:30 today", MOVE_HAIRCUT)
    sent = _writes(m, monkeypatch)
    before = set(m.link.cards)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()                                    # this build's check passes on its own calendar, Gmail opens
    assert m.cc.gmail_check_passed()
    for _ in range(2):
        m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    p = m.ledger.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()
    assert m.cc.approval_holds(p, pid) is False
    assert _haircut_sent(sent) == [] and haircut_at(m) == "10:00" and not _kept_receipts(m)
    back = _new_approve_cards(m, before)
    assert len(back) == 1 and "approved this before Harness was updated" in back[0]["text"]


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_one_writer_refuses_a_loose_version_before_sending_and_undo_and_revert_do_too(m, monkeypatch):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"]
    sent = _writes(m, monkeypatch)
    for version in ('W/"h"', "", None):
        with pytest.raises(calendar_change.Stopped) as e:
            m.cc._gmail_write("change", GMAIL, HAIRCUT, {"summary": "x"}, version)
        assert e.value.kind == "stale" and e.value.loose and e.value.unsent
        with pytest.raises(calendar_change.Stopped):
            m.cc._gmail_write("drop", GMAIL, HAIRCUT, None, version)
    _loosen_haircut(m, "weak")
    step = {"cal": "gmail", "how": "change", "id": HAIRCUT, "fields": {"summary": "Other"}, "etag": 'W/"h"'}
    monkeypatch.setattr(m.cc, "_undo_attempt", lambda s: True)
    assert m.cc._undo_gmail(step, {}) == "loose"
    assert m.cc._revert_one({"cal": "gmail", "id": HAIRCUT, "wrote": {"summary": "Haircut"}}) == "failed"
    assert sent == []


@pytest.mark.card_only
@pytest.mark.install_gate
def test_open_without_protection_still_sends_a_loose_version_without_if_match_as_before(m, monkeypatch):
    seed_haircut(m)
    _loosen_haircut(m, "weak")
    gate = calendar_change.card_gate(m.ledger)
    gate.setdefault("override", {})["gmail"] = {"by": "owner", "at": "2026-11-11T12:00:00+00:00", "unprotected": True}
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    seen = []
    chg = m.gmail.change
    monkeypatch.setattr(m.gmail, "change", lambda a, uid, f, etag: seen.append(etag) or chg(a, uid, f, etag))
    monkeypatch.setattr(CC, "self_check", lambda self: [])
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30" and seen == [None]               # his tap's path: unchanged


# -- 2. its own hidden calendar ------------------------------------------------------------------------------------

def _spy_addresses(m, monkeypatch):
    calls = []
    for name in ("insert", "change", "drop", "look"):
        real = getattr(m.gmail, name)
        monkeypatch.setattr(m.gmail, name, lambda *a, _r=real, _n=name: calls.append((_n, a[0])) or _r(*a))
    return calls


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_probe_writes_only_on_its_own_hidden_unselected_unshared_calendar_made_once(m, monkeypatch):
    seed_haircut(m)
    calls = _spy_addresses(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["gmail"]
    ident = _check_cal(m)
    assert ident and ident != GMAIL
    entry = m.gmail.calendars[ident]
    assert entry["summary"] == "Harness check" and entry["accessRole"] == "owner"
    assert entry["hidden"] is True and entry["selected"] is False
    writes = [c for c in calls if c[0] != "look"]
    assert writes and {a for _, a in writes} == {ident}                    # nothing on his calendar
    assert [c for c in calls if c[1] != ident] == []                        # not even a read of his
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["where"]["calendar"] == GMAIL
    assert calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["calendar"] == ident
    # A second check (a newer install, say) reuses it: made once, never shared (no sharing call exists at all).
    gate = calendar_change.card_gate(m.ledger)
    gate["self_check"]["gmail"].update(result="", retry_at="2000-01-01T00:00:00+00:00")
    gate["verified"].pop("gmail")
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    assert m.cc.self_check() == ["gmail"]
    assert [x for x in m.gmail.log if x[0] == "make_calendar"] == [("make_calendar", "Harness check")]
    assert len(m.gmail.calendars) == 1
    assert not hasattr(google_cal.GoogleCalendar, "share_calendar") and not any(
        "acl" in name.lower() for name in dir(google_cal.GoogleCalendar))


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["unmade", "unreadable", "not_hidden"])
def test_a_check_calendar_that_cant_be_made_or_read_fails_closed_with_one_message(m, monkeypatch, how):
    seed_haircut(m)
    if how == "unmade":
        monkeypatch.setattr(m.gmail, "make_calendar", lambda s, d: ("unknown", ""))
    elif how == "unreadable":
        monkeypatch.setattr(m.gmail, "calendar_entry", lambda ident: ("unknown", None))
    else:
        monkeypatch.setattr(m.gmail, "hide_calendar", lambda ident: ("ok", {"id": ident, "accessRole": "owner",
                                                                            "hidden": False, "selected": True}))
    sent = _writes(m, monkeypatch)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    for _ in range(calendar_change.SELF_CHECK_RETRIES + 2):               # every try, about 20 minutes apart
        m.c.tick()
        m.clock.t += timedelta(minutes=21)
    assert "gmail" in calendar_change.closed_providers(m.ledger) and not m.cc.gmail_check_passed()
    assert sent == []                                                      # nothing written anywhere
    told = closed_told(m, "Gmail")
    assert len(told) == 1 and "its own hidden check calendar" in told[0]
    assert "Nothing of yours was written or changed." in told[0] and "Open cards without the check" in m.labels()


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_create_whose_answer_was_lost_is_found_again_by_its_mark_never_made_twice(m, monkeypatch):
    real = m.gmail.make_calendar

    def lost(summary, description):
        real(summary, description)
        return "unknown", ""                                               # made, but the answer never came
    monkeypatch.setattr(m.gmail, "make_calendar", lost)
    assert m.cc.check_calendar() == ""
    monkeypatch.setattr(m.gmail, "make_calendar", real)
    ident = m.cc.check_calendar()
    assert ident and list(m.gmail.calendars) == [ident] and m.gmail.calendars[ident]["hidden"] is True


# -- 3. its test series is bounded ---------------------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_probe_series_is_count_3_inside_january_2001(m, monkeypatch):
    inserted = []
    ins = m.gmail.insert
    monkeypatch.setattr(m.gmail, "insert", lambda a, ev: inserted.append(ev) or ins(a, ev))
    assert run_check(m, monkeypatch) == ["gmail"]
    series = [ev for ev in inserted if ev.get("recurrence")]
    assert len(series) == 1 and series[0]["recurrence"] == ["RRULE:FREQ=DAILY;COUNT=3"]
    first = datetime.fromisoformat(series[0]["start"]["dateTime"])
    days = [(first + timedelta(days=i)).astimezone(ZoneInfo(TZ)) for i in range(3)]
    assert all(d.year == 2001 and d.month == 1 for d in days)
    assert all(d.astimezone(timezone.utc).year == 2001 and d.astimezone(timezone.utc).month == 1 for d in days)


# -- 4. durable cleanup --------------------------------------------------------------------------------------------

def _drop_fails(m, monkeypatch, ident, times):
    """Deletes of the test events picked by `ident` fail, `times` in all: the one writer's (with If-Match) and, since
    PR 135 round 2, the fenced delete with none on the check calendar alike."""
    real, real_check = m.gmail.drop, m.gmail.drop_check
    failed = []

    def drop(address, uid, etag):
        if ident(uid) and len(failed) < times:
            failed.append(uid)
            return calendar_change.caldav.Outcome("unknown")
        return real(address, uid, etag)

    def drop_check(address, uid):
        if ident(uid) and len(failed) < times:
            failed.append(uid)
            return calendar_change.caldav.Outcome("unknown")
        return real_check(address, uid)
    monkeypatch.setattr(m.gmail, "drop", drop)
    monkeypatch.setattr(m.gmail, "drop_check", drop_check)
    return failed


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_delete_that_fails_twice_then_works_is_retried_on_a_tick_and_gmail_stays_closed_until_it_is_done(
        m, monkeypatch):
    seed_haircut(m)
    series = lambda: calendar_change.self_check_ids(  # noqa: E731
        calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["run"])[1]
    # Its writes run on a worker thread: the series is told by its own fields, not from the ledger.
    failed = _drop_fails(m, monkeypatch, lambda uid: bool(m.gmail.events.get(uid, {}).get("recurrence")), 2)
    assert run_check(m, monkeypatch) == []                                 # teardown and its sweep both failed
    assert len(failed) == 2
    mine = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]
    assert mine["kind"] == "unfinished" and calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["cleanup_left"]
    assert "gmail" in calendar_change.closed_providers(m.ledger) and not m.cc.gmail_check_passed()
    runs = m.cc._self_check_runs()
    assert len(runs) == 1 and [e["id"] for e in _test_events(m)] == [series()]
    # Before its backoff is up, a tick doesn't try again.
    m.c.tick()
    assert len(failed) == 2 and m.cc._self_check_runs() == runs
    # Once it is (no restart in between), a tick tries again, and the delete works.
    m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_SWEEP_S * 2 + 1)
    m.c.tick()
    assert _test_events(m) == [] and m.cc._self_check_runs() == []
    assert m.ledger.get_meta(calendar_change.SELF_CHECK_SWEEP) is None
    assert "gmail" in calendar_change.closed_providers(m.ledger)          # still closed: no check has passed yet
    # The check's own retry then passes, with nothing left, and only then does Gmail open. Nothing was said.
    m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
    m.c.tick()
    assert m.cc.gmail_check_passed() and _test_events(m) == [] and m.cc._self_check_runs() == []
    assert not closed_told(m, "Gmail")


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_cleanup_left_pending_survives_a_restart_with_its_backoff_and_is_swept_at_the_next_start(m, monkeypatch):
    real = m.gmail.drop
    # Every test series's delete fails until the restart.
    _drop_fails(m, monkeypatch, lambda uid: bool(m.gmail.events.get(uid, {}).get("recurrence")), 10 ** 6)
    assert run_check(m, monkeypatch) == []
    first = json.loads(m.ledger.get_meta(calendar_change.SELF_CHECK_SWEEP))
    assert first["tries"] >= 1 and first["next"] > calendar_change.iso(m.ledger.now())
    for _ in range(2):                                                     # each failed sweep waits longer
        m.clock.t += timedelta(minutes=30)
        m.c.tick()
    later = json.loads(m.ledger.get_meta(calendar_change.SELF_CHECK_SWEEP))
    assert later["tries"] > first["tries"]
    assert m.cc._self_check_runs() and _test_events(m)                    # still pending, kept in the ledger
    assert "gmail" in calendar_change.closed_providers(m.ledger) and not m.cc.gmail_check_passed()
    # A restart: the pending runs are read from the ledger and swept at the start.
    monkeypatch.setattr(m.gmail, "drop", real)
    monkeypatch.setattr(m.gmail, "drop_check", type(m.gmail).drop_check.__get__(m.gmail))
    m.cc._where_seen = None
    m.cc.sweep_test_events()
    assert _test_events(m) == [] and m.cc._self_check_runs() == []


# -- 5. the docs --------------------------------------------------------------------------------------------------

def test_the_docs_say_probe_events_live_on_the_hidden_check_calendar_and_live_google_is_unverified():
    import pathlib
    docs = (pathlib.Path(__file__).resolve().parents[1] / "harness" / "DOCS.md").read_text()
    part = docs.split("**Not verified about the check after installing**", 1)[1].split("\n- **", 1)[0]
    assert "not yet run against live" in part and "Google" in part
    assert "Harness check" in part and "hidden" in part
    assert "shared with at full detail" in part and "can't see the check's test events" in part
    assert "COUNT=3" in docs and "January 2001" in docs
